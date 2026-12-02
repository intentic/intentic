//! What the computer plays and what its microphone hears: WASAPI loopback of an output ([`Loopback`]) and capture of an
//! input ([`Microphone`]), each of the default device or of one device held by its id. When nothing plays, loopback delivers
//! nothing at all: a read that waited a whole packet's time returns silence, which cast-core does not send, and its
//! loop goes on noticing whether anyone still listens. A microphone always delivers, so its reads are paced by the
//! device. A mono microphone is widened to stereo by Windows' conversion, or copied to both channels here where the
//! conversion refuses.
//!
//! `new` follows the default device. It is looked up at every open, and a source closes itself (its read fails, and
//! cast-core opens it again) when the device goes (`AUDCLNT_E_DEVICE_INVALIDATED`: headphones unplugged) or when
//! another device becomes the default (headphones plugged in, a microphone chosen in Settings), which Windows says
//! through an `IMMNotificationClient`. `of` holds its one device whatever the default: its read fails when that device
//! is removed or disabled, and opening it again fails until it is back.
//!
//! The loop follows voxl's Windows loopback (MIT).

use super::{DEFAULT_BACKLOG_MS, Discontinuities, Stream, join_mta};
use cast_core::audio::AudioSource;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use windows::Win32::Foundation::PROPERTYKEY;
use windows::Win32::Media::Audio::{
    AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM, AUDCLNT_STREAMFLAGS_LOOPBACK,
    AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY, DEVICE_STATE, DEVICE_STATE_ACTIVE, EDataFlow, ERole,
    IMMDeviceEnumerator, IMMNotificationClient, IMMNotificationClient_Impl, MMDeviceEnumerator,
    eCapture, eConsole, eRender,
};
use windows::Win32::System::Com::{CLSCTX_ALL, CoCreateInstance};
use windows::core::{PCWSTR, implement};

/// WASAPI loopback of the default output device, or of one ([`Loopback::of`]).
#[derive(Default)]
pub struct Loopback(Endpoint);

/// WASAPI capture of the default microphone, or of one ([`Microphone::of`]).
#[derive(Default)]
pub struct Microphone(Endpoint);

// The COM objects are used on the audio thread alone, which opens, reads and closes them.
unsafe impl Send for Loopback {}
unsafe impl Send for Microphone {}

impl Loopback {
    pub fn new() -> Loopback {
        Loopback::default()
    }

    /// Loopback of the output whose Windows id is `id` ([`super::AudioEndpoint::id`]), whichever is the default.
    pub fn of(id: String) -> Loopback {
        Loopback(Endpoint::of(id))
    }

    /// The same, keeping `ms` of sound for a reader that falls behind (see [`super::DEFAULT_BACKLOG_MS`]).
    pub fn with_backlog_ms(mut self, ms: u32) -> Loopback {
        self.0.backlog_ms = ms;
        self
    }

    /// The packets flagged as discontinuous since it last opened.
    pub fn discontinuities(&self) -> Discontinuities {
        self.0.discontinuities()
    }
}

impl Microphone {
    pub fn new() -> Microphone {
        Microphone::default()
    }

    /// Capture of the microphone whose Windows id is `id` ([`super::AudioEndpoint::id`]), whichever is the default.
    pub fn of(id: String) -> Microphone {
        Microphone(Endpoint::of(id))
    }

    /// The same, keeping `ms` of sound for a reader that falls behind (see [`super::DEFAULT_BACKLOG_MS`]).
    pub fn with_backlog_ms(mut self, ms: u32) -> Microphone {
        self.0.backlog_ms = ms;
        self
    }

    /// The packets flagged as discontinuous since it last opened.
    pub fn discontinuities(&self) -> Discontinuities {
        self.0.discontinuities()
    }
}

impl AudioSource for Loopback {
    fn open(&mut self) -> Result<(), String> {
        self.0
            .open("loopback", eRender, AUDCLNT_STREAMFLAGS_LOOPBACK)
    }

    fn read(&mut self, pcm: &mut [i16]) -> Result<(), String> {
        self.0.read("loopback", pcm)
    }

    fn close(&mut self) {
        self.0.close();
    }

    fn backlog_ns(&self) -> u64 {
        self.0.backlog_ns()
    }
}

impl AudioSource for Microphone {
    fn open(&mut self) -> Result<(), String> {
        self.0.open("microphone", eCapture, 0)
    }

    fn read(&mut self, pcm: &mut [i16]) -> Result<(), String> {
        self.0.read("microphone", pcm)
    }

    fn close(&mut self) {
        self.0.close();
    }

    fn backlog_ns(&self) -> u64 {
        self.0.backlog_ns()
    }
}

/// One flow's default device, or the device `device` names, captured: the stream and the watch on the device changing
/// (another default, or the held one gone).
struct Endpoint {
    /// Windows' id of the device held, NUL-terminated UTF-16; None to follow the default.
    device: Option<Vec<u16>>,
    /// The buffer asked for at each open.
    backlog_ms: u32,
    stream: Option<Stream>,
    watch: Option<Watch>,
}

impl Default for Endpoint {
    fn default() -> Endpoint {
        Endpoint {
            device: None,
            backlog_ms: DEFAULT_BACKLOG_MS,
            stream: None,
            watch: None,
        }
    }
}

impl Endpoint {
    /// The buffer WASAPI gave while open, else the one asked for.
    fn backlog_ns(&self) -> u64 {
        self.stream.as_ref().map_or_else(
            || u64::from(self.backlog_ms) * 1_000_000,
            |stream| stream.buffer_ns,
        )
    }

    fn discontinuities(&self) -> Discontinuities {
        self.stream
            .as_ref()
            .map(|stream| stream.discontinuities)
            .unwrap_or_default()
    }

    fn of(id: String) -> Endpoint {
        Endpoint {
            device: Some(id.encode_utf16().chain(std::iter::once(0)).collect()),
            ..Endpoint::default()
        }
    }

    fn open(&mut self, what: &'static str, flow: EDataFlow, flags: u32) -> Result<(), String> {
        self.close();
        let e = |e: windows::core::Error| format!("{what}: {e}");
        let flags =
            flags | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
        join_mta();
        // SAFETY: COM on this (the audio) thread, and the default device's audio client.
        unsafe {
            let en: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(e)?;
            // Watched before the device is looked up, so a change between the two is not missed.
            let held = self
                .device
                .as_deref()
                .map(|id| String::from_utf16_lossy(&id[..id.len() - 1]));
            let watch = Watch::new(en.clone(), flow, held);
            let dev = match &self.device {
                None => en.GetDefaultAudioEndpoint(flow, eConsole).map_err(e)?,
                Some(id) => {
                    let dev = en
                        .GetDevice(PCWSTR(id.as_ptr()))
                        .map_err(|_| format!("{what}: the device is not connected"))?;
                    // Windows keeps a device it has seen, unplugged or disabled: only an active one opens.
                    if dev.GetState().map_err(e)? != DEVICE_STATE_ACTIVE {
                        return Err(format!("{what}: the device is not connected"));
                    }
                    dev
                }
            };
            let backlog = self.backlog_ms;
            let activated = || dev.Activate(CLSCTX_ALL, None).map_err(e);
            let stream = match Stream::start(what, activated()?, flags, 2, backlog) {
                Ok(s) => s,
                // A microphone whose mono the conversion would not widen: taken as it is, copied to both channels.
                Err(stereo) if flow == eCapture => {
                    Stream::start(what, activated()?, flags, 1, backlog).map_err(|_| stereo)?
                }
                Err(err) => return Err(err),
            };
            self.stream = Some(stream);
            self.watch = watch;
        }
        Ok(())
    }

    fn read(&mut self, what: &str, pcm: &mut [i16]) -> Result<(), String> {
        if self
            .watch
            .as_ref()
            .is_some_and(|w| w.changed.load(Ordering::Relaxed))
        {
            return Err(match self.device {
                None => format!("{what}: the default device changed"),
                Some(_) => format!("{what}: the device was removed"),
            });
        }
        self.stream
            .as_mut()
            .ok_or_else(|| format!("{what} is not open"))?
            .read(pcm)
    }

    fn close(&mut self) {
        self.stream = None;
        self.watch = None;
    }
}

/// Which device is the default for one flow, or whether one held device is still there, watched: `changed` is set
/// when another device becomes the default, or the held one is removed or leaves the active state. Unregistered on
/// drop.
struct Watch {
    en: IMMDeviceEnumerator,
    client: IMMNotificationClient,
    changed: Arc<AtomicBool>,
}

impl Watch {
    /// None when Windows will not take the callback: the source then follows the default only when its device goes.
    ///
    /// # Safety
    /// COM on this thread.
    unsafe fn new(en: IMMDeviceEnumerator, flow: EDataFlow, held: Option<String>) -> Option<Watch> {
        let changed = Arc::new(AtomicBool::new(false));
        let client: IMMNotificationClient = DeviceChanged {
            flow,
            held,
            changed: changed.clone(),
        }
        .into();
        // SAFETY: a callback object kept alive by the Watch until it is unregistered.
        match unsafe { en.RegisterEndpointNotificationCallback(&client) } {
            Ok(()) => Some(Watch {
                en,
                client,
                changed,
            }),
            Err(e) => {
                log::warn!("audio: not told when the default device changes ({e})");
                None
            }
        }
    }
}

impl Drop for Watch {
    fn drop(&mut self) {
        // SAFETY: the callback `new` registered.
        let _ = unsafe { self.en.UnregisterEndpointNotificationCallback(&self.client) };
    }
}

/// Windows' callback on audio devices. Following the default, it sets a flag when the default device of `flow` (for
/// the console role, the one the sources open) changes; holding one device, when that device is removed or leaves the
/// active state (unplugged, disabled). It is called on a thread of Windows' own and must not block.
#[implement(IMMNotificationClient)]
struct DeviceChanged {
    flow: EDataFlow,
    /// The id of the device held; None to follow the default.
    held: Option<String>,
    changed: Arc<AtomicBool>,
}

impl DeviceChanged_Impl {
    fn is_held(&self, id: &PCWSTR) -> bool {
        // SAFETY: Windows' id string, valid for the callback.
        self.held.as_deref().is_some_and(|held| {
            !id.is_null() && unsafe { id.to_string() }.is_ok_and(|id| id == held)
        })
    }
}

impl IMMNotificationClient_Impl for DeviceChanged_Impl {
    fn OnDeviceStateChanged(&self, id: &PCWSTR, state: DEVICE_STATE) -> windows::core::Result<()> {
        if state != DEVICE_STATE_ACTIVE && self.is_held(id) {
            self.changed.store(true, Ordering::Relaxed);
        }
        Ok(())
    }

    fn OnDeviceAdded(&self, _id: &PCWSTR) -> windows::core::Result<()> {
        Ok(())
    }

    fn OnDeviceRemoved(&self, id: &PCWSTR) -> windows::core::Result<()> {
        if self.is_held(id) {
            self.changed.store(true, Ordering::Relaxed);
        }
        Ok(())
    }

    fn OnDefaultDeviceChanged(
        &self,
        flow: EDataFlow,
        role: ERole,
        _id: &PCWSTR,
    ) -> windows::core::Result<()> {
        if self.held.is_none() && flow == self.flow && role == eConsole {
            self.changed.store(true, Ordering::Relaxed);
        }
        Ok(())
    }

    fn OnPropertyValueChanged(
        &self,
        _id: &PCWSTR,
        _key: &PROPERTYKEY,
    ) -> windows::core::Result<()> {
        Ok(())
    }
}
