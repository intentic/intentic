//! A linked sandbox seeing through this computer's cameras and driving their controls, captured here and sent down that
//! sandbox's uplink as JPEG frames (`schemas/device-camera.ts`). The daemon's own calls, like `GET /info`: no token, the
//! uplink being the sandbox's alone, and every route but the list held to `seeCamera` in that uplink's `allow`.
//!
//! - [`Cameras`] is what each OS brings ([`platform`]): its cameras, and opening one.
//! - [`Seeing`] holds one capture per camera, shared by every stream and snapshot of every uplink: opened on the first
//!   reader, closed as the last leaves, listed in the status (`watching`) while it runs so the person at the computer is
//!   shown who watches. The capture thread ([`capture`]) never waits for a reader: each holds a newest-frame slot, never
//!   a queue, so one that falls behind gets the newest frame next and a gap in `seq`.
//! - Controls are read and set through the running capture's own device, between frames, or else on the device opened
//!   for that call alone (never its capture); a set is taken whole or not at all ([`apply`]).
//! - [`route`] serves `/camera/list`, `/camera/stream`, `/camera/snapshot` and `/camera/controls`: the frames
//!   ([`wire`]), a tick every second without one, `paused`/`resumed` around the person's pause (capture closed, light
//!   off), and `end` when the switch goes off (`revoked`, within a second), the camera goes (`lost`) or remoted stops
//!   (`shutdown`).

mod capture;
pub mod choose;
pub mod jpeg;
pub mod names;
pub mod platform;
pub mod route;
pub mod wire;

#[cfg(target_os = "linux")]
pub mod linux;
#[cfg(test)]
mod tests;
#[cfg(windows)]
pub mod windows;

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use bytes::Bytes;
use tokio::sync::{Notify, oneshot, watch};

pub use choose::{Asked, Rejected, camera_id};
pub use platform::{
    Cameras, Control, ControlType, Device, Encoding, Facing, Format, Formats, Image, Kind, Listed,
    MenuOption, Refused, Setting, Shot,
};

use crate::config::{Allow, Config};
use crate::status::{Status, Watcher, Watching};
use crate::token::now_ms;
use wire::{End, Event};

/// This computer's cameras: Media Foundation on Windows, V4L2 on Linux, else none.
pub fn platform() -> Arc<dyn Cameras> {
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

/// The card's switch every route but the list is held to.
pub const SWITCH: &str = "seeCamera";

/// The id of whichever colour camera the OS lists first.
pub const DEFAULT: &str = "default";

/// Whether `seeCamera` is on in an uplink's allow.
pub fn granted(allow: &Allow) -> bool {
    allow.see_camera
}

/// How long after a capture's first frame its pictures count as settled (exposure and white balance found): what a
/// snapshot that opened the camera waits out, discarding the frames before.
pub const SETTLE: Duration = Duration::from_millis(750);

/// JPEG's quality for a frame remoted encodes, when none is asked.
pub const QUALITY_DEFAULT: u8 = 80;

/// How long a question for a running capture's device may wait for its thread (a frame apart, at most a second).
const ASK_PATIENCE: Duration = Duration::from_secs(5);

/// One frame as a reader gets it: `seq` counting the frames its capture took, captured at `mono_ns`.
#[derive(Debug, Clone)]
pub struct Picture {
    pub seq: u64,
    pub mono_ns: u64,
    pub jpeg: Bytes,
}

/// What a capture handed a reader since it last looked: the newest frame alone, never a queue.
#[derive(Debug, Default)]
pub struct Slot {
    pub picture: Option<Picture>,
    pub events: Vec<Event>,
    pub end: Option<End>,
}

/// One stream or snapshot being read: its capture puts each frame in its slot, over whatever was there, and wakes it.
pub struct Reader {
    pub id: u64,
    pub uplink: String,
    /// JPEG's quality for the frames remoted encodes for it.
    pub quality: u8,
    pub since: u64,
    slot: Mutex<Slot>,
    pub wake: Notify,
}

impl Reader {
    fn new(id: u64, uplink: &str, quality: u8) -> Reader {
        Reader {
            id,
            uplink: uplink.to_owned(),
            quality,
            since: now_ms(),
            slot: Mutex::new(Slot::default()),
            wake: Notify::new(),
        }
    }

    /// The newest frame, in place of one not yet taken.
    fn offer(&self, picture: Picture) {
        let mut slot = self.slot.lock().expect("reader poisoned");
        if slot.end.is_some() {
            return;
        }
        slot.picture = Some(picture);
        drop(slot);
        self.wake.notify_one();
    }

    fn tell(&self, event: Event) {
        self.slot
            .lock()
            .expect("reader poisoned")
            .events
            .push(event);
        self.wake.notify_one();
    }

    /// The last thing it will send; anything after is dropped.
    fn end(&self, end: End) {
        self.slot
            .lock()
            .expect("reader poisoned")
            .end
            .get_or_insert(end);
        self.wake.notify_one();
    }

    /// Everything waiting, taken.
    pub fn take(&self) -> Slot {
        std::mem::take(&mut *self.slot.lock().expect("reader poisoned"))
    }
}

/// Where a capture's first open stands.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Opening {
    Pending,
    Open,
    Failed(Refused),
}

/// A camera's formats and controls as they stand.
#[derive(Debug, Clone, PartialEq)]
pub struct Described {
    pub formats: Formats,
    pub controls: Vec<Control>,
}

/// Why a control set was not taken: one control refused (400, nothing changed), or the camera itself failing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SetFailed {
    Rejected(Rejected),
    Refused(Refused),
}

/// Something asked of a running capture's device, answered on its thread between frames.
pub(crate) enum Ask {
    Describe(oneshot::Sender<Result<Described, String>>),
    Set(
        Vec<(String, Setting)>,
        oneshot::Sender<Result<Vec<Control>, SetFailed>>,
    ),
}

/// A camera opened for a capture: the hub starts it on its capture thread.
pub struct Opened {
    pub device: Box<dyn Device>,
    /// The native format to capture in ([`choose::choose`]).
    pub format: Format,
    pub label: String,
}

/// One camera being captured, and everyone reading it.
pub struct Capture {
    pub camera: String,
    pub label: String,
    pub since: u64,
    format: Mutex<Format>,
    readers: Mutex<Vec<Arc<Reader>>>,
    opening: watch::Sender<Opening>,
    /// Taken out of the hub: a reader joining now opens a capture of its own.
    closed: AtomicBool,
    /// The newest frame, at the first quality encoded, for a snapshot over a running stream.
    newest: Mutex<Option<Picture>>,
    /// From when (monotonic ns) frames count as settled: [`SETTLE`] past the first frame since the camera started.
    settled_from: AtomicU64,
    asks: Mutex<Vec<Ask>>,
    /// Wakes the capture's thread out of the pause: a reader left, or something was asked of the device.
    nudge: Notify,
}

impl Capture {
    pub fn format(&self) -> Format {
        *self.format.lock().expect("capture poisoned")
    }

    fn readers(&self) -> Vec<Arc<Reader>> {
        self.readers.lock().expect("capture poisoned").clone()
    }

    /// Resolves once the first open succeeded or failed.
    pub async fn opened(&self) -> Opening {
        let mut opening = self.opening.subscribe();
        match opening.wait_for(|state| *state != Opening::Pending).await {
            Ok(state) => state.clone(),
            Err(_) => Opening::Failed(Refused::Unavailable(
                "the capture ended before it opened".into(),
            )),
        }
    }

    /// Whether a frame captured at `mono_ns` came after the camera settled.
    pub fn settled(&self, mono_ns: u64) -> bool {
        mono_ns >= self.settled_from.load(Ordering::SeqCst)
    }

    /// The newest frame, if the camera has settled by it.
    pub fn newest_settled(&self) -> Option<Picture> {
        self.newest
            .lock()
            .expect("capture poisoned")
            .clone()
            .filter(|picture| self.settled(picture.mono_ns))
    }

    fn ask(&self, ask: Ask) {
        self.asks.lock().expect("capture poisoned").push(ask);
        self.nudge.notify_one();
    }

    fn take_asks(&self) -> Vec<Ask> {
        std::mem::take(&mut *self.asks.lock().expect("capture poisoned"))
    }
}

/// Every capture running, shared by every uplink's streams and snapshots.
pub struct Seeing {
    cameras: Arc<dyn Cameras>,
    status: Arc<Status>,
    config: watch::Receiver<Config>,
    captures: Mutex<HashMap<String, Arc<Capture>>>,
    next: AtomicU64,
}

/// A reader's seat on its capture, given up when dropped (the stream ended, the snapshot was taken).
pub struct Seat {
    pub capture: Arc<Capture>,
    pub reader: Arc<Reader>,
    seeing: Arc<Seeing>,
}

impl Drop for Seat {
    fn drop(&mut self) {
        self.capture
            .readers
            .lock()
            .expect("capture poisoned")
            .retain(|reader| reader.id != self.reader.id);
        self.seeing.publish(&self.capture);
        self.capture.nudge.notify_one();
    }
}

impl Seeing {
    pub fn new(
        cameras: Arc<dyn Cameras>,
        status: Arc<Status>,
        config: watch::Receiver<Config>,
    ) -> Arc<Seeing> {
        Arc::new(Seeing {
            cameras,
            status,
            config,
            captures: Mutex::new(HashMap::new()),
            next: AtomicU64::new(1),
        })
    }

    pub fn cameras(&self) -> &Arc<dyn Cameras> {
        &self.cameras
    }

    fn paused(&self) -> bool {
        self.config.borrow().paused
    }

    /// Holds the capture's thread while the person's pause stands, until it lifts, the capture's last reader left, or
    /// something is asked of the device (answered between waits).
    fn wait_out_pause(&self, capture: &Capture) {
        let mut config = self.config.clone();
        let nudged = capture.nudge.notified();
        if capture.readers.lock().expect("capture poisoned").is_empty()
            || !capture.asks.lock().expect("capture poisoned").is_empty()
        {
            return;
        }
        crate::blocking::block_on(crate::blocking::either(
            async move {
                // The configuration gone means remoted is stopping: its readers leaving says the rest.
                if config.wait_for(|config| !config.paused).await.is_err() {
                    std::future::pending::<()>().await;
                }
            },
            nudged,
        ));
    }

    /// The capture of `camera` running now, if any.
    pub fn running(&self, camera: &str) -> Option<Arc<Capture>> {
        self.captures
            .lock()
            .expect("captures poisoned")
            .get(camera)
            .filter(|held| !held.closed.load(Ordering::SeqCst))
            .cloned()
    }

    /// Takes a seat on `camera`'s capture: the running one (`opened` dropped unopened), or one started with `opened`.
    /// Without `opened`, None when none runs. The caller waits on [`Capture::opened`] before it answers.
    pub fn join(
        self: &Arc<Self>,
        camera: &str,
        uplink: &str,
        quality: u8,
        opened: Option<Opened>,
    ) -> Option<Seat> {
        let reader = Arc::new(Reader::new(
            self.next.fetch_add(1, Ordering::Relaxed),
            uplink,
            quality,
        ));
        let mut captures = self.captures.lock().expect("captures poisoned");
        let running = captures
            .get(camera)
            .filter(|held| !held.closed.load(Ordering::SeqCst))
            .cloned();
        let capture = match (running, opened) {
            (Some(capture), _) => capture,
            (None, None) => return None,
            (None, Some(opened)) => {
                let capture = Arc::new(Capture {
                    camera: camera.to_owned(),
                    label: opened.label.clone(),
                    since: now_ms(),
                    format: Mutex::new(opened.format),
                    readers: Mutex::new(Vec::new()),
                    opening: watch::Sender::new(Opening::Pending),
                    closed: AtomicBool::new(false),
                    newest: Mutex::new(None),
                    settled_from: AtomicU64::new(u64::MAX),
                    asks: Mutex::new(Vec::new()),
                    nudge: Notify::new(),
                });
                captures.insert(camera.to_owned(), capture.clone());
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
        Some(Seat {
            capture,
            reader,
            seeing: self.clone(),
        })
    }

    /// Takes the capture out of the hub when nobody reads it any more (or `always`, its camera gone); answers whether
    /// it did, after which its thread stops the camera and ends.
    fn retire(&self, capture: &Arc<Capture>, always: bool) -> bool {
        let mut captures = self.captures.lock().expect("captures poisoned");
        let readers = capture.readers.lock().expect("capture poisoned");
        if !always && !readers.is_empty() {
            return false;
        }
        capture.closed.store(true, Ordering::SeqCst);
        if captures
            .get(&capture.camera)
            .is_some_and(|held| Arc::ptr_eq(held, capture))
        {
            captures.remove(&capture.camera);
        }
        drop(readers);
        drop(captures);
        self.status.watching(&capture.camera, None);
        true
    }

    /// The capture as the status lists it, or gone from it once closed.
    fn publish(&self, capture: &Capture) {
        // Under the readers' lock, which `retire` holds as it closes the capture: a capture closed meanwhile is never
        // listed again after `retire` took it out of the status.
        let readers = capture.readers.lock().expect("capture poisoned");
        if capture.closed.load(Ordering::SeqCst) {
            return self.status.watching(&capture.camera, None);
        }
        let watching = Watching {
            camera: capture.camera.clone(),
            label: capture.label.clone(),
            since: capture.since,
            readers: readers
                .iter()
                .map(|reader| Watcher {
                    uplink: reader.uplink.clone(),
                    since: reader.since,
                })
                .collect(),
        };
        self.status.watching(&capture.camera, Some(watching));
        drop(readers);
    }

    /// Streams and snapshots being read of each camera now, every uplink's.
    pub fn watchers(&self) -> HashMap<String, usize> {
        self.captures
            .lock()
            .expect("captures poisoned")
            .values()
            .map(|capture| {
                (
                    capture.camera.clone(),
                    capture.readers.lock().expect("capture poisoned").len(),
                )
            })
            .collect()
    }

    /// Streams and snapshots being read now.
    pub fn streams(&self) -> usize {
        self.watchers().values().sum()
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

    /// The camera's formats and controls: from its running capture's device, or from the device opened for this alone.
    pub async fn describe(self: &Arc<Self>, camera: &str) -> Result<Described, Refused> {
        if let Some(capture) = self.running(camera) {
            let (answer, answered) = oneshot::channel();
            capture.ask(Ask::Describe(answer));
            if let Ok(Ok(described)) = tokio::time::timeout(ASK_PATIENCE, answered).await {
                return described.map_err(Refused::Unavailable);
            }
            // The capture ended meanwhile: the device is free to open.
        }
        let cameras = self.cameras.clone();
        let camera = camera.to_owned();
        tokio::task::spawn_blocking(move || {
            let mut device = cameras.open(&camera)?;
            let formats = device.formats().map_err(Refused::Unavailable)?;
            let controls = device.controls().map_err(Refused::Unavailable)?;
            Ok(Described { formats, controls })
        })
        .await
        .unwrap_or_else(|e| {
            Err(Refused::Unavailable(format!(
                "reading the camera failed: {e}"
            )))
        })
    }

    /// The controls set, all or none, as they stand after; every reader of the camera is told `controls-changed`.
    pub async fn set(
        self: &Arc<Self>,
        camera: &str,
        set: Vec<(String, Setting)>,
    ) -> Result<Vec<Control>, SetFailed> {
        let mut done = None;
        if let Some(capture) = self.running(camera) {
            let (answer, answered) = oneshot::channel();
            capture.ask(Ask::Set(set.clone(), answer));
            if let Ok(Ok(result)) = tokio::time::timeout(ASK_PATIENCE, answered).await {
                done = Some(result);
            }
        }
        let result = match done {
            Some(result) => result,
            None => {
                let cameras = self.cameras.clone();
                let camera = camera.to_owned();
                tokio::task::spawn_blocking(move || {
                    let mut device = cameras.open(&camera).map_err(SetFailed::Refused)?;
                    apply(&mut *device, &set)
                })
                .await
                .unwrap_or_else(|e| {
                    Err(SetFailed::Refused(Refused::Unavailable(format!(
                        "setting the camera's controls failed: {e}"
                    ))))
                })
            }
        };
        if result.is_ok()
            && let Some(capture) = self.running(camera)
        {
            for reader in capture.readers() {
                reader.tell(Event::ControlsChanged);
            }
        }
        result
    }
}

/// The settings applied in the order given, after [`choose::check`] found every one takeable; one the camera then
/// refuses puts back those applied before it, so nothing is changed. Answers the controls as they stand after.
pub fn apply(
    device: &mut dyn Device,
    set: &[(String, Setting)],
) -> Result<Vec<Control>, SetFailed> {
    let unavailable = |e: String| SetFailed::Refused(Refused::Unavailable(e));
    let before = device.controls().map_err(unavailable)?;
    choose::check(&before, set).map_err(SetFailed::Rejected)?;
    for (at, (id, setting)) in set.iter().enumerate() {
        if let Err(e) = device.set(id, *setting) {
            for (done, _) in set[..at].iter().rev() {
                if let Some(was) = before.iter().find(|c| &c.id == done) {
                    restore(device, was);
                }
            }
            let label = before
                .iter()
                .find(|c| &c.id == id)
                .map_or(id.as_str(), |c| c.label.as_str());
            return Err(SetFailed::Rejected(Rejected::new(
                id,
                format!("the camera did not take {label}: {e}; nothing was changed"),
            )));
        }
    }
    device.controls().map_err(unavailable)
}

/// A control put back as it was: its value, then its auto mode if it had it on.
fn restore(device: &mut dyn Device, was: &Control) {
    let mut put = |setting| {
        if let Err(e) = device.set(&was.id, setting) {
            log::warn!("camera: {} could not be put back: {e}", was.id);
        }
    };
    put(Setting::Value(was.value));
    if was.auto {
        put(Setting::Auto);
    }
}
