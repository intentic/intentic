//! What a computer's cameras are made of, one implementation per OS: the cameras there are, and opening one. The hub
//! ([`super::Seeing`]) owns the rest: one capture per camera shared by every reader, JPEG for a camera that sends raw
//! frames, the frames on the wire, the controls applied all or none.
//!
//! - Windows (`super::windows`): Media Foundation's video capture sources, their controls through `IAMCameraControl`
//!   and `IAMVideoProcAmp`.
//! - Linux (`super::linux`): V4L2, `/dev/video*` that capture, mmap streaming, the user and camera control classes.

use serde::Serialize;

use super::wire::js_number;

/// How a native format reaches remoted: JPEG the camera made (passed on as it came), or raw frames remoted encodes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Encoding {
    Mjpeg,
    Raw,
}

/// A format the camera captures in natively.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Format {
    pub width: u32,
    pub height: u32,
    #[serde(serialize_with = "js_number")]
    pub fps: f64,
    pub encoding: Encoding,
}

impl Format {
    pub fn new(width: u32, height: u32, fps: f64, encoding: Encoding) -> Format {
        Format {
            width,
            height,
            fps,
            encoding,
        }
    }

    pub fn area(&self) -> u64 {
        u64::from(self.width) * u64::from(self.height)
    }

    /// The same size and rate, whatever the encoding.
    pub fn same_picture(&self, other: &Format) -> bool {
        self.width == other.width
            && self.height == other.height
            && (self.fps - other.fps).abs() < 0.01
    }
}

/// A camera's native formats, and the one it captures in when nothing is asked (the OS's current one).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Formats {
    pub list: Vec<Format>,
    pub default: Option<Format>,
}

/// What the camera sees: colour, or infrared (Windows Hello's), which most uses do not want.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Color,
    Infrared,
}

/// Where it points, as far as the OS says.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Facing {
    Front,
    Back,
    External,
    Unknown,
}

/// How a control is set.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ControlType {
    /// An integer from min to max in steps of step.
    Range,
    /// 0 or 1.
    Boolean,
    /// One of `options`' values.
    Menu,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct MenuOption {
    pub value: i64,
    pub label: String,
}

/// A control as it stands, by the id both OSes' sets share (kebab-case: `exposure`, `focus`, `zoom`, …).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Control {
    pub id: String,
    /// In the OS's words.
    pub label: String,
    #[serde(rename = "type")]
    pub kind: ControlType,
    pub min: i64,
    pub max: i64,
    pub step: i64,
    pub default: i64,
    pub value: i64,
    /// The camera can set it itself, and whether it does now.
    pub auto_capable: bool,
    pub auto: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub options: Option<Vec<MenuOption>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
}

/// One control's new state: a value (which turns its auto mode off), or handed back to the camera.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Setting {
    Value(i64),
    Auto,
}

/// One camera as the OS lists it, before the hub adds who may see it and who does.
#[derive(Debug, Clone, PartialEq)]
pub struct Listed {
    /// remoted's id for it ([`super::camera_id`]).
    pub id: String,
    /// In the computer's own words.
    pub label: String,
    pub kind: Kind,
    pub facing: Facing,
    pub available: bool,
    pub reason: Option<String>,
}

/// Why a camera cannot be seen or driven, as the routes answer it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refused {
    /// 404: no such camera here.
    NoSuch(String),
    /// 409: another program holds it and will not share it.
    Busy(String),
    /// 501: not on this platform.
    NotHere(String),
    /// 503: it would not open (the OS's camera privacy setting, a driver error).
    Unavailable(String),
}

impl Refused {
    pub fn words(&self) -> &str {
        match self {
            Refused::NoSuch(words)
            | Refused::Busy(words)
            | Refused::NotHere(words)
            | Refused::Unavailable(words) => words,
        }
    }
}

/// One frame as the camera handed it over.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Image {
    /// A whole JPEG the camera made (MJPEG), possibly without its Huffman tables.
    Jpeg(Vec<u8>),
    /// YUV 4:2:2 packed Y0 U Y1 V; `stride` bytes per row.
    Yuy2 {
        width: u32,
        height: u32,
        stride: usize,
        data: Vec<u8>,
    },
    /// YUV 4:2:0: a Y plane of `height` rows, then interleaved U V at half height; `stride` bytes per row of either.
    Nv12 {
        width: u32,
        height: u32,
        stride: usize,
        data: Vec<u8>,
    },
    /// One byte of luminance per pixel (an infrared camera's).
    Gray {
        width: u32,
        height: u32,
        stride: usize,
        data: Vec<u8>,
    },
}

/// A frame and the moment it was captured, on the computer's monotonic clock ([`crate::audio::clock::mono_ns`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Shot {
    pub mono_ns: u64,
    pub image: Image,
}

/// One camera, opened: its controls and formats are read and set without capturing; `start` turns its capture (and its
/// light) on and `stop` off again. Every call may block (a driver asked); the hub calls them on a thread of its own.
pub trait Device: Send {
    /// Its native formats.
    fn formats(&mut self) -> Result<Formats, String>;

    /// Its controls as they stand.
    fn controls(&mut self) -> Result<Vec<Control>, String>;

    /// One control set; the hub has checked it against [`Device::controls`] already.
    fn set(&mut self, id: &str, setting: Setting) -> Result<(), String>;

    /// Starts capturing in `format` (one of [`Device::formats`]); answers the format it captures in.
    fn start(&mut self, format: &Format) -> Result<Format, Refused>;

    /// The next frame, waiting at most about a second: None when none came meanwhile (a camera stalled in the dark, a
    /// frame the driver flagged broken). An error is the capture broken (unplugged, taken by another program): before
    /// the first frame it refuses the stream (`Busy` its 409), after it the hub stops the camera and starts it again.
    fn read(&mut self) -> Result<Option<Shot>, Refused>;

    /// Stops capturing: the light goes off. Its controls stay readable.
    fn stop(&mut self);
}

/// One OS's cameras. Both calls may block; the routes call them on a blocking thread.
pub trait Cameras: Send + Sync + 'static {
    /// Whether this build sees cameras on this platform at all: `/info`'s `camera`.
    fn backend(&self) -> bool;

    /// Every camera there is, in the OS's order, with whether it can be opened now.
    fn list(&self) -> Vec<Listed>;

    /// The camera of this id, opened but not capturing.
    fn open(&self, id: &str) -> Result<Box<dyn Device>, Refused>;
}

/// A computer remoted sees no camera on (macOS for now).
pub struct Unsupported;

impl Cameras for Unsupported {
    fn backend(&self) -> bool {
        false
    }

    fn list(&self) -> Vec<Listed> {
        Vec::new()
    }

    fn open(&self, _id: &str) -> Result<Box<dyn Device>, Refused> {
        Err(Refused::NotHere(not_here()))
    }
}

pub fn not_here() -> String {
    format!(
        "intentic-remoted sees no camera on {} yet",
        std::env::consts::OS
    )
}
