//! The computer's sound, as cast-core's [`AudioSource`]: what it plays ([`Loopback`]), its microphone ([`Microphone`])
//! and one program's sound alone, or everything but one program's ([`ProcessLoopback`]). All of them are WASAPI in
//! shared mode (no driver, nothing installed), with Windows converting the device's own format to cast-core's 48 kHz
//! stereo 16-bit (`AUTOCONVERTPCM`). The rest says what there is to listen to: the programs playing sound
//! ([`sessions`]) and the default devices' names ([`default_device_label`]), which is how a computer with no microphone
//! is told apart.
//!
//! Every source runs its COM on the thread that opens, reads and closes it (cast-core's audio thread), in the
//! multithreaded apartment. [`sessions`] and [`default_device_label`] join it on the calling thread for the call alone,
//! so they are safe from any thread, a tokio worker's included.

use cast_core::audio::{CHANNELS, FRAME, RATE};
use std::collections::VecDeque;
use std::time::{Duration, Instant};
use windows::Win32::Foundation::{CloseHandle, HANDLE};
use windows::Win32::Media::Audio::{
    AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_SHAREMODE_SHARED, IAudioCaptureClient, IAudioClient,
    IMMDeviceEnumerator, MMDeviceEnumerator, WAVEFORMATEX, eCapture, eConsole, eRender,
};
use windows::Win32::System::Com::{
    CLSCTX_ALL, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoUninitialize, STGM_READ,
};
use windows::Win32::System::Threading::{CreateEventW, WaitForSingleObject};
use windows::Win32::System::Variant::VT_LPWSTR;

mod endpoint;
mod process;
mod sessions;

pub use endpoint::{Loopback, Microphone};
pub use process::{LoopbackMode, ProcessLoopback, process_loopback_supported};
pub use sessions::{AudioSession, sessions};

const WAVE_FORMAT_PCM: u16 = 1;

/// The capture buffer, in 100 ns units: 100 ms. It is drained every 2 ms (or when WASAPI signals a packet), so a 10 ms
/// packet leaves within about 12 ms of being played; its size is only how far a reader may fall behind before sound is
/// lost, and a packet is taken as soon as it is there whatever the size.
const BUFFER: i64 = 1_000_000;

/// How long a stream that was delivering a moment ago is waited for before a read gives up on it: its next packet is
/// late, not missing. A stream with nothing for longer is quiet, and a read returns silence after a packet's time.
const LATE: Duration = Duration::from_millis(30);

/// Which way a device's sound goes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Flow {
    /// An output: speakers, headphones.
    Render,
    /// An input: a microphone.
    Capture,
}

/// The default device's own name for `flow` (`Speakers (Realtek(R) Audio)`, `Microphone Array (Intel® Smart Sound)`),
/// or None when the computer has no such device.
pub fn default_device_label(flow: Flow) -> Option<String> {
    let _com = Com::join();
    let dataflow = match flow {
        Flow::Render => eRender,
        Flow::Capture => eCapture,
    };
    // SAFETY: COM joined above for the call, and a property value read by its type (it clears itself on drop).
    unsafe {
        let en: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok()?;
        let dev = en.GetDefaultAudioEndpoint(dataflow, eConsole).ok()?;
        let name = dev.OpenPropertyStore(STGM_READ).ok().and_then(|store| {
            let value = store.GetValue(&PKEY_DEVICE_FRIENDLY_NAME).ok()?;
            let inner = &value.Anonymous.Anonymous;
            (inner.vt == VT_LPWSTR)
                .then(|| inner.Anonymous.pwszVal.to_string().ok())
                .flatten()
        });
        // A device with no name of its own is still there.
        Some(
            name.filter(|n| !n.is_empty())
                .unwrap_or_else(|| match flow {
                    Flow::Render => "Speakers".into(),
                    Flow::Capture => "Microphone".into(),
                }),
        )
    }
}

/// `PKEY_Device_FriendlyName`, written out rather than pulling in the Function Discovery bindings for one key.
const PKEY_DEVICE_FRIENDLY_NAME: windows::Win32::Foundation::PROPERTYKEY =
    windows::Win32::Foundation::PROPERTYKEY {
        fmtid: windows::core::GUID::from_u128(0xa45c254e_df1c_4efd_8020_67d146a850e0),
        pid: 14,
    };

/// Puts the calling (audio) thread in the multithreaded apartment and leaves it there, as a source's thread is its own.
fn join_mta() {
    // SAFETY: COM on this thread; an apartment it is already in is kept.
    let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
}

/// COM on a thread that is not ours (a tokio worker's), for one call: joined to the multithreaded apartment and left
/// again on drop, so the thread is as it was. A thread already in a single-threaded apartment keeps it, and COM works
/// there too.
struct Com(bool);

impl Com {
    fn join() -> Com {
        // SAFETY: COM on this thread, undone by Drop exactly when it succeeded.
        Com(unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok())
    }
}

impl Drop for Com {
    fn drop(&mut self) {
        if self.0 {
            // SAFETY: balances the CoInitializeEx that succeeded in `join`.
            unsafe { CoUninitialize() };
        }
    }
}

/// 16-bit PCM at cast-core's rate.
fn pcm_format(channels: u16) -> WAVEFORMATEX {
    let align = channels * 2;
    WAVEFORMATEX {
        wFormatTag: WAVE_FORMAT_PCM,
        nChannels: channels,
        nSamplesPerSec: RATE,
        nAvgBytesPerSec: RATE * u32::from(align),
        nBlockAlign: align,
        wBitsPerSample: 16,
        cbSize: 0,
    }
}

/// One started capture and what it read not yet handed out: the part every source shares, closed (stopped) on drop.
struct Stream {
    /// Which source, for its errors: `loopback`, `microphone`, `process loopback`.
    what: &'static str,
    client: IAudioClient,
    capture: IAudioCaptureClient,
    /// What WASAPI delivers: 2, or 1 for a microphone the conversion would not widen, copied to both channels here.
    channels: u16,
    /// Signalled by WASAPI when a packet is ready, for a stream opened with `AUDCLNT_STREAMFLAGS_EVENTCALLBACK`;
    /// without it the buffer is polled every 2 ms.
    event: Option<HANDLE>,
    /// Interleaved stereo samples read and not yet handed out.
    pending: VecDeque<i16>,
    /// When a packet last arrived, sound or silence.
    last: Option<Instant>,
}

impl Stream {
    /// Initializes `client` for `channels` of 16-bit PCM at cast-core's rate with `flags` (an event made for it when
    /// they ask for one) and starts it.
    ///
    /// # Safety
    /// COM on this thread, and `client` freshly activated.
    unsafe fn start(
        what: &'static str,
        client: IAudioClient,
        flags: u32,
        channels: u16,
    ) -> Result<Stream, String> {
        use windows::Win32::Media::Audio::AUDCLNT_STREAMFLAGS_EVENTCALLBACK;
        let e = |e: windows::core::Error| format!("{what}: {e}");
        let fmt = pcm_format(channels);
        // SAFETY: the caller's client, initialized once; the event is closed by Drop (or here when the start fails).
        unsafe {
            client
                .Initialize(AUDCLNT_SHAREMODE_SHARED, flags, BUFFER, 0, &fmt, None)
                .map_err(e)?;
            let event = if flags & AUDCLNT_STREAMFLAGS_EVENTCALLBACK != 0 {
                let ev = CreateEventW(None, false, false, None).map_err(e)?;
                if let Err(err) = client.SetEventHandle(ev) {
                    let _ = CloseHandle(ev);
                    return Err(e(err));
                }
                Some(ev)
            } else {
                None
            };
            let stream = Stream {
                what,
                capture: client.GetService().map_err(e)?,
                client,
                channels,
                event,
                pending: VecDeque::new(),
                last: None,
            };
            stream.client.Start().map_err(e)?;
            Ok(stream)
        }
    }

    /// Moves what WASAPI holds into `pending`.
    fn drain(&mut self) -> Result<(), String> {
        let what = self.what;
        // SAFETY: the capture client's buffer, read and released packet by packet.
        unsafe {
            loop {
                match self.capture.GetNextPacketSize() {
                    Ok(0) => return Ok(()),
                    Ok(_) => {}
                    Err(e) => return Err(format!("{what}: {e}")),
                }
                let (mut data, mut frames, mut flags) = (std::ptr::null_mut(), 0u32, 0u32);
                self.capture
                    .GetBuffer(&mut data, &mut frames, &mut flags, None, None)
                    .map_err(|e| format!("{what}: {e}"))?;
                if frames == 0 {
                    let _ = self.capture.ReleaseBuffer(0);
                    return Ok(());
                }
                self.last = Some(Instant::now());
                let n = frames as usize * usize::from(self.channels);
                if flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0 || data.is_null() {
                    self.pending.extend(std::iter::repeat_n(
                        0i16,
                        frames as usize * CHANNELS as usize,
                    ));
                } else {
                    let samples = std::slice::from_raw_parts(data as *const i16, n);
                    if self.channels == 1 {
                        self.pending.extend(samples.iter().flat_map(|&s| [s, s]));
                    } else {
                        self.pending.extend(samples.iter().copied());
                    }
                }
                let _ = self.capture.ReleaseBuffer(frames);
            }
        }
    }

    /// The next 10 ms into `pcm`, as [`AudioSource::read`](cast_core::audio::AudioSource::read) promises. A quiet
    /// stream (loopback delivers nothing at all while nothing plays) gives silence after a packet's time, which
    /// cast-core does not send; a stream that was delivering a moment ago is waited for up to [`LATE`] instead, so a
    /// packet that is only late is not cut into silence mid-sound.
    fn read(&mut self, pcm: &mut [i16]) -> Result<(), String> {
        let want = FRAME * CHANNELS as usize;
        let start = Instant::now();
        loop {
            self.drain()?;
            if self.pending.len() >= want {
                for (dst, src) in pcm[..want].iter_mut().zip(self.pending.drain(..want)) {
                    *dst = src;
                }
                squelch(&mut pcm[..want]);
                return Ok(());
            }
            let now = Instant::now();
            let quiet = start + Duration::from_millis(10);
            let deadline = self.last.map_or(quiet, |t| quiet.max(t + LATE));
            if now >= deadline {
                let have = self.pending.len();
                for (i, dst) in pcm[..want].iter_mut().enumerate() {
                    *dst = if i < have { self.pending[i] } else { 0 };
                }
                self.pending.clear();
                squelch(&mut pcm[..want]);
                return Ok(());
            }
            match self.event {
                // SAFETY: the event this stream made, alive until Drop.
                Some(ev) => unsafe {
                    let ms = (deadline - now).as_millis().clamp(1, 10) as u32;
                    WaitForSingleObject(ev, ms);
                },
                None => std::thread::sleep(Duration::from_millis(2)),
            }
        }
    }
}

/// A packet no louder than one step either side of zero (-90 dBFS) made exact silence. Process loopback delivers a
/// quiet program as a steady stream of such packets (measured on rog: every packet peaked at 1 with nothing playing),
/// where loopback of the output delivers nothing; as zeros they are silence cast-core does not send.
fn squelch(pcm: &mut [i16]) {
    if pcm.iter().all(|s| s.unsigned_abs() <= 1) {
        pcm.fill(0);
    }
}

impl Drop for Stream {
    fn drop(&mut self) {
        // SAFETY: the client `start` started, and the event it made.
        unsafe {
            let _ = self.client.Stop();
            if let Some(ev) = self.event.take() {
                let _ = CloseHandle(ev);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::squelch;

    #[test]
    fn a_packet_of_dither_is_silence_and_anything_louder_is_kept() {
        let mut dither = [1i16, -1, 0, 1, 0, -1];
        squelch(&mut dither);
        assert_eq!(dither, [0; 6]);
        let mut quiet = [1i16, -1, 2, 0, 0, -1];
        squelch(&mut quiet);
        assert_eq!(quiet, [1, -1, 2, 0, 0, -1]);
    }
}
