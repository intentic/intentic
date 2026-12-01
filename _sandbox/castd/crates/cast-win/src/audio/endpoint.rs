//! What the computer plays and what its microphone hears, from the default device: WASAPI loopback of the default
//! output ([`Loopback`]) and capture of the default input ([`Microphone`]). When nothing plays, loopback delivers
//! nothing at all: a read that waited a whole packet's time returns silence, which cast-core does not send, and its
//! loop goes on noticing whether anyone still listens. A microphone always delivers, so its reads are paced by the
//! device. A mono microphone is widened to stereo by Windows' conversion, or copied to both channels here where the
//! conversion refuses.
//!
//! Both follow the default device. It is looked up at every open, and a source closes itself (its read fails, and
//! cast-core opens it again) when the device goes (`AUDCLNT_E_DEVICE_INVALIDATED`: headphones unplugged) or when
//! another device becomes the default (headphones plugged in, a microphone chosen in Settings), which Windows says
//! through an `IMMNotificationClient`.
//!
//! The loop follows voxl's Windows loopback (MIT).

use super::{Stream, join_mta};
use cast_core::audio::AudioSource;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use windows::Win32::Foundation::PROPERTYKEY;
use windows::Win32::Media::Audio::{
    AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM, AUDCLNT_STREAMFLAGS_LOOPBACK,
    AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY, DEVICE_STATE, EDataFlow, ERole, IMMDeviceEnumerator,
    IMMNotificationClient, IMMNotificationClient_Impl, MMDeviceEnumerator, eCapture, eConsole,
    eRender,
};
use windows::Win32::System::Com::{CLSCTX_ALL, CoCreateInstance};
use windows::core::{PCWSTR, implement};

/// WASAPI loopback of the default output device.
#[derive(Default)]
pub struct Loopback(Endpoint);

/// WASAPI capture of the default microphone.
#[derive(Default)]
pub struct Microphone(Endpoint);

// The COM objects are used on the audio thread alone, which opens, reads and closes them.
unsafe impl Send for Loopback {}
unsafe impl Send for Microphone {}

impl Loopback {
    pub fn new() -> Loopback {
        Loopback::default()
    }
}

impl Microphone {
    pub fn new() -> Microphone {
        Microphone::default()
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
}

/// The default device of one flow, captured: the stream and the watch on which device is the default.
#[derive(Default)]
struct Endpoint {
    stream: Option<Stream>,
    watch: Option<Watch>,
}

impl Endpoint {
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
            // Watched before the default is looked up, so a change between the two is not missed.
            let watch = Watch::new(en.clone(), flow);
            let dev = en.GetDefaultAudioEndpoint(flow, eConsole).map_err(e)?;
            let stream =
                match Stream::start(what, dev.Activate(CLSCTX_ALL, None).map_err(e)?, flags, 2) {
                    Ok(s) => s,
                    // A microphone whose mono the conversion would not widen: taken as it is, copied to both channels.
                    Err(stereo) if flow == eCapture => {
                        Stream::start(what, dev.Activate(CLSCTX_ALL, None).map_err(e)?, flags, 1)
                            .map_err(|_| stereo)?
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
            return Err(format!("{what}: the default device changed"));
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

/// Which device is the default for one flow, watched: `changed` is set when another one becomes it. Unregistered on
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
    unsafe fn new(en: IMMDeviceEnumerator, flow: EDataFlow) -> Option<Watch> {
        let changed = Arc::new(AtomicBool::new(false));
        let client: IMMNotificationClient = DefaultChanged {
            flow,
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

/// Windows' callback on audio devices, which sets a flag when the default device of `flow` (for the console role, the
/// one the sources open) changes. It is called on a thread of Windows' own and must not block.
#[implement(IMMNotificationClient)]
struct DefaultChanged {
    flow: EDataFlow,
    changed: Arc<AtomicBool>,
}

impl IMMNotificationClient_Impl for DefaultChanged_Impl {
    fn OnDeviceStateChanged(
        &self,
        _id: &PCWSTR,
        _state: DEVICE_STATE,
    ) -> windows::core::Result<()> {
        Ok(())
    }

    fn OnDeviceAdded(&self, _id: &PCWSTR) -> windows::core::Result<()> {
        Ok(())
    }

    fn OnDeviceRemoved(&self, _id: &PCWSTR) -> windows::core::Result<()> {
        Ok(())
    }

    fn OnDefaultDeviceChanged(
        &self,
        flow: EDataFlow,
        role: ERole,
        _id: &PCWSTR,
    ) -> windows::core::Result<()> {
        if flow == self.flow && role == eConsole {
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
