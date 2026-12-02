//! A PulseAudio source as the screen's sound (voxl's): castd's is the window's sink's monitor. Linux, the
//! `pulse-source` feature; PipeWire's Pulse server answers it too.
//!
//! libpulse-simple is opened at run time, never linked (2026-12-01): intentic-remoted's one Linux binary runs on
//! computers with no PulseAudio at all, where opening a source says so instead of the binary refusing to start. castd's
//! image has the library, so nothing changes for it but the moment a missing one is noticed.

use crate::audio::{AudioSource, CHANNELS, FRAME, RATE};
use std::ffi::{CString, c_char, c_int, c_void};
use std::sync::OnceLock;

#[repr(C)]
struct PaSampleSpec {
    format: c_int,
    rate: u32,
    channels: u8,
}
#[repr(C)]
struct PaBufferAttr {
    maxlength: u32,
    tlength: u32,
    prebuf: u32,
    minreq: u32,
    fragsize: u32,
}

type SimpleNew = unsafe extern "C" fn(
    server: *const c_char,
    name: *const c_char,
    dir: c_int,
    dev: *const c_char,
    stream: *const c_char,
    ss: *const PaSampleSpec,
    map: *const c_void,
    attr: *const PaBufferAttr,
    error: *mut c_int,
) -> *mut c_void;
type SimpleRead = unsafe extern "C" fn(
    s: *mut c_void,
    data: *mut c_void,
    bytes: usize,
    error: *mut c_int,
) -> c_int;
type SimpleFree = unsafe extern "C" fn(s: *mut c_void);

/// libpulse-simple's three calls, from the library opened once for the process.
struct Simple {
    new: SimpleNew,
    read: SimpleRead,
    free: SimpleFree,
    // Held so the functions above stay mapped.
    _lib: libloading::Library,
}

// libpulse-simple's soname: the version every distribution has shipped since PulseAudio 0.9.
const LIBRARY: &str = "libpulse-simple.so.0";

fn simple() -> Result<&'static Simple, String> {
    static SIMPLE: OnceLock<Result<Simple, String>> = OnceLock::new();
    SIMPLE
        .get_or_init(|| {
            // SAFETY: libpulse-simple's initialisers have no preconditions, and each symbol is read with the type of
            // its declaration in <pulse/simple.h>.
            unsafe {
                let lib = libloading::Library::new(LIBRARY)
                    .map_err(|e| format!("PulseAudio is not installed ({e})"))?;
                let new = *lib
                    .get::<SimpleNew>(b"pa_simple_new\0")
                    .map_err(|e| format!("{LIBRARY}: {e}"))?;
                let read = *lib
                    .get::<SimpleRead>(b"pa_simple_read\0")
                    .map_err(|e| format!("{LIBRARY}: {e}"))?;
                let free = *lib
                    .get::<SimpleFree>(b"pa_simple_free\0")
                    .map_err(|e| format!("{LIBRARY}: {e}"))?;
                Ok(Simple {
                    new,
                    read,
                    free,
                    _lib: lib,
                })
            }
        })
        .as_ref()
        .map_err(Clone::clone)
}

/// Whether libpulse-simple opens on this computer, and if not, why.
pub fn available() -> Result<(), String> {
    simple().map(|_| ())
}

// libpulse's PA_SAMPLE_S16LE and PA_STREAM_RECORD.
const PA_SAMPLE_S16LE: c_int = 3;
const PA_STREAM_RECORD: c_int = 2;

/// One PulseAudio source, recorded 10 ms at a time while open.
pub struct Pulse {
    source: CString,
    /// The client and stream name the sound server shows (pavucontrol, GNOME's privacy indicator).
    name: CString,
    /// How many 10 ms fragments the server holds while nobody reads (`maxlength`), past which it drops the oldest.
    backlog_frags: u32,
    stream: *mut c_void,
}

/// castd's own: a viewer's sound is live, and 80 ms behind is already too late to hear with the picture.
const LIVE_BACKLOG_FRAGS: u32 = 8;

// The stream is used by one thread at a time: the audio thread that owns the source.
unsafe impl Send for Pulse {}

impl Pulse {
    /// The source named `source` (`--audio-source`).
    pub fn new(source: String) -> Result<Pulse, String> {
        let source =
            CString::new(source).map_err(|_| "--audio-source holds a NUL byte".to_string())?;
        Ok(Pulse {
            source,
            name: c"castd".into(),
            backlog_frags: LIVE_BACKLOG_FRAGS,
            stream: std::ptr::null_mut(),
        })
    }

    /// The same source with the server holding up to `ms` of sound while the reader stalls, instead of castd's 80 ms.
    /// (2026-12-02) remoted's hearing asks for seconds: a transcript that loses a phrase's first words because a busy
    /// computer descheduled the capture thread for a quarter of a second is wrong, a second of latency is not. It
    /// costs no latency while the reader keeps up: `fragsize` alone sets when sound is handed over.
    pub fn with_backlog_ms(mut self, ms: u32) -> Pulse {
        self.backlog_frags = (ms / 10).max(LIVE_BACKLOG_FRAGS);
        self
    }

    /// The same source under another client name than castd's.
    pub fn named(mut self, name: &str) -> Pulse {
        if let Ok(name) = CString::new(name) {
            self.name = name;
        }
        self
    }
}

impl AudioSource for Pulse {
    fn open(&mut self) -> Result<(), String> {
        self.close();
        let simple = simple()?;
        let ss = PaSampleSpec {
            format: PA_SAMPLE_S16LE,
            rate: RATE,
            channels: CHANNELS,
        };
        let frag = (FRAME * 4) as u32;
        let attr = PaBufferAttr {
            maxlength: frag * self.backlog_frags,
            tlength: u32::MAX,
            prebuf: u32::MAX,
            minreq: u32::MAX,
            fragsize: frag,
        };
        let mut err = 0;
        // SAFETY: NUL-terminated names and specs that outlive the call.
        let s = unsafe {
            (simple.new)(
                std::ptr::null(),
                self.name.as_ptr(),
                PA_STREAM_RECORD,
                self.source.as_ptr(),
                self.name.as_ptr(),
                &ss,
                std::ptr::null(),
                &attr,
                &mut err,
            )
        };
        if s.is_null() {
            return Err(format!("pulse connect failed ({err})"));
        }
        self.stream = s;
        Ok(())
    }

    fn read(&mut self, pcm: &mut [i16]) -> Result<(), String> {
        if self.stream.is_null() {
            return Err("pulse read on a closed source".into());
        }
        let simple = simple()?;
        let mut err = 0;
        // SAFETY: an open stream, and pcm's own length in bytes.
        let read = unsafe {
            (simple.read)(
                self.stream,
                pcm.as_mut_ptr() as *mut c_void,
                pcm.len() * 2,
                &mut err,
            )
        };
        if read < 0 {
            return Err(format!("pulse read failed ({err})"));
        }
        Ok(())
    }

    fn close(&mut self) {
        if !self.stream.is_null() {
            // A stream exists only once the library opened.
            if let Ok(simple) = simple() {
                // SAFETY: the stream pa_simple_new made, freed once.
                unsafe { (simple.free)(self.stream) };
            }
            self.stream = std::ptr::null_mut();
        }
    }

    fn backlog_ns(&self) -> u64 {
        u64::from(self.backlog_frags) * 10_000_000
    }
}

impl Drop for Pulse {
    fn drop(&mut self) {
        self.close();
    }
}
