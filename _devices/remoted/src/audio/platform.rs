//! What a computer's sound is made of, one implementation per OS: the sources there are, and opening one. The hub
//! ([`super::Hearing`]) owns the rest: one capture per source shared by every reader, the encoding, the frames.
//!
//! - Linux (`super::linux`): PulseAudio, or PipeWire's pulse server, through libpulse-simple opened at run time (each
//!   sink's monitor, each source); one program's sound through `parec`.
//! - Windows (`super::windows`, cast-win): WASAPI loopback and capture of the default devices or of each endpoint, and
//!   process loopback.

use cast_core::audio::AudioSource;

use super::SourceId;

/// One source as `/audio/sources` lists it, before the hub adds who may hear it and who does.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Listed {
    pub id: SourceId,
    /// In the computer's own words: the output device, the microphone, the program.
    pub label: String,
    /// A program's executable name, for `app` alone.
    pub process: Option<String>,
    /// For one output or microphone (`output:<endpoint>`, `mic:<endpoint>`), whether it is the default now.
    pub is_default: bool,
    pub available: bool,
    pub reason: Option<String>,
}

impl Listed {
    pub fn available(id: SourceId, label: String) -> Listed {
        Listed {
            id,
            label,
            process: None,
            is_default: false,
            available: true,
            reason: None,
        }
    }

    pub fn unavailable(id: SourceId, label: String, reason: String) -> Listed {
        Listed {
            id,
            label,
            process: None,
            is_default: false,
            available: false,
            reason: Some(reason),
        }
    }

    /// One output or microphone, open-able, and whether it is the default.
    pub fn endpoint(id: SourceId, label: String, is_default: bool) -> Listed {
        Listed {
            is_default,
            ..Listed::available(id, label)
        }
    }
}

/// A source ready to open: the hub opens it on its capture thread.
pub struct Opened {
    pub source: Box<dyn AudioSource>,
    pub label: String,
    /// The label again, asked after the source reopened (a device unplugged): a different one is said to readers as
    /// `device-changed`. None where it cannot change (a program).
    pub relabel: Option<Box<dyn Fn() -> Option<String> + Send>>,
}

/// Why a source cannot be heard, as the route answers it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refused {
    /// 404: no such source here (a program that is not playing sound).
    NoSuch(String),
    /// 501: not on this platform (leaving a program out on Linux).
    NotHere(String),
    /// 503: there is nothing to open now (no microphone, no sound server).
    Unavailable(String),
}

/// One OS's sound. `list` and `open` may block (a sound server asked, COM): the routes call them on a blocking thread.
pub trait Sounds: Send + Sync + 'static {
    /// Whether this build captures sound on this platform at all: `/info`'s `audio`.
    fn backend(&self) -> bool;

    /// The default output and microphone, then each output and microphone connected (each `output:<endpoint>` and
    /// `mic:<endpoint>`, the default among them said), and with `apps` the programs playing sound, each with whether it
    /// can be opened.
    fn list(&self, apps: bool) -> Vec<Listed>;

    /// The source for `id`; `exclude` is a program left out of `output` (Windows 10 2004 and later). An endpoint not
    /// connected now is [`Refused::NoSuch`].
    fn open(&self, id: &SourceId, exclude: Option<u32>) -> Result<Opened, Refused>;
}

/// A computer remoted hears nothing on (macOS for now).
pub struct Unsupported;

impl Sounds for Unsupported {
    fn backend(&self) -> bool {
        false
    }

    fn list(&self, _apps: bool) -> Vec<Listed> {
        let why = not_here();
        vec![
            Listed::unavailable(SourceId::Output, "Output".into(), why.clone()),
            Listed::unavailable(SourceId::Mic, "Microphone".into(), why),
        ]
    }

    fn open(&self, _id: &SourceId, _exclude: Option<u32>) -> Result<Opened, Refused> {
        Err(Refused::NotHere(not_here()))
    }
}

fn not_here() -> String {
    format!(
        "intentic-remoted hears no sound on {} yet",
        std::env::consts::OS
    )
}
