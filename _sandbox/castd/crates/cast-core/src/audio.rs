//! The screen's sound (voxl's): an [`AudioSource`] -> Opus, 10 ms packets, to every viewer that turned sound on.
//! Captures only while one has; silence is not sent. castd's source is a PulseAudio monitor (pulse.rs); a Windows
//! backend's would be WASAPI loopback, resampled to what [`AudioSource::read`] promises.
//!
//! [`OpusEncoder`] is the encoder on its own, for a daemon that sends sound some other way (intentic-remoted's
//! `/audio/stream`): mono or stereo, any of Opus's applications and frame sizes, at 48 kHz.

use browser_wire::MediaAudio;

pub const RATE: u32 = 48000;
pub const CHANNELS: u8 = 2;
/// Samples per channel in one packet: 10 ms.
pub const FRAME: usize = 480;

/// The sound's format for `hello`: Opus, 48 kHz stereo.
pub fn format() -> MediaAudio {
    MediaAudio {
        codec: "opus".into(),
        sample_rate: RATE,
        channels: CHANNELS,
    }
}

/// Where the sound comes from. Runs on the audio thread ([`spawn`]): `open` when the first viewer turns sound on,
/// `read` until nobody listens (checked every 50 packets, half a second of sound), then `close`. While nobody listens
/// the thread sleeps on the hub's `listeners` bell, rung by a viewer turning sound on.
pub trait AudioSource: Send + 'static {
    /// Starts capturing; an error is logged and the open tried again two seconds later.
    fn open(&mut self) -> Result<(), String>;
    /// Blocks until the next 10 ms are in `pcm`: 48 kHz, stereo, signed 16-bit, interleaved (FRAME * CHANNELS
    /// samples). An error closes the source, which is opened again while viewers listen.
    fn read(&mut self, pcm: &mut [i16]) -> Result<(), String>;
    /// Stops capturing.
    fn close(&mut self);
    /// How much sound the system holds for this source while nobody reads it, in nanoseconds: a reader that stalls for
    /// less loses nothing and reads the held sound in a burst after, one that stalls for longer loses the oldest. A
    /// timeline built from arrival times (remoted's `Stamper`) needs it to tell the two apart. The default is a
    /// cautious 60 ms, for a source that does not say.
    fn backlog_ns(&self) -> u64 {
        60_000_000
    }
}

/// A platform's source picked at run time (a daemon's `Box<dyn AudioSource>`) is a source too.
impl AudioSource for Box<dyn AudioSource> {
    fn open(&mut self) -> Result<(), String> {
        (**self).open()
    }
    fn read(&mut self, pcm: &mut [i16]) -> Result<(), String> {
        (**self).read(pcm)
    }
    fn close(&mut self) {
        (**self).close()
    }
    fn backlog_ns(&self) -> u64 {
        (**self).backlog_ns()
    }
}

/// What an [`OpusEncoder`] is tuned for: libopus's applications (`OPUS_APPLICATION_*`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Application {
    /// Speech (a call): leans towards SILK.
    Voip,
    /// Music and anything else that should sound like its input.
    Audio,
    /// The lowest delay, CELT alone and no look-ahead: a screen's sound, played as it is watched.
    RestrictedLowDelay,
}

#[cfg(any(feature = "opus", feature = "opus1"))]
pub use opus::{OpusEncoder, spawn};

#[cfg(any(feature = "opus", feature = "opus1"))]
mod opus {
    use super::{Application, AudioSource, CHANNELS, FRAME, RATE};
    use crate::header::{Header, KIND_AUDIO};
    use crate::hub::{Hub, Media, Out};
    use bytes::Bytes;
    #[cfg(feature = "opus")]
    use std::ffi::{c_int, c_void};
    use std::sync::Arc;
    use std::sync::atomic::Ordering;
    use std::time::{Duration, Instant};

    /// The frame sizes Opus codes at 48 kHz, in samples per channel: 2.5, 5, 10, 20, 40 and 60 ms.
    const FRAME_SIZES: [usize; 6] = [120, 240, 480, 960, 1920, 2880];

    #[cfg(feature = "opus")]
    #[link(name = "opus")]
    unsafe extern "C" {
        fn opus_encoder_create(
            fs: i32,
            channels: c_int,
            application: c_int,
            error: *mut c_int,
        ) -> *mut c_void;
        fn opus_encoder_ctl(st: *mut c_void, request: c_int, ...) -> c_int;
        fn opus_encode(
            st: *mut c_void,
            pcm: *const i16,
            frame_size: c_int,
            data: *mut u8,
            max: i32,
        ) -> i32;
        fn opus_encoder_destroy(st: *mut c_void);
    }

    // Opus's OPUS_SET_BITRATE.
    #[cfg(feature = "opus")]
    const OPUS_SET_BITRATE_REQUEST: c_int = 4002;

    /// Opus at 48 kHz, one or two channels, at a bitrate: libopus where the `opus` feature links it, else opus1
    /// (libopus 1.6 ported to Rust, BSD-3-Clause), for a build that has no libopus to link (Windows), with the same
    /// settings.
    pub struct OpusEncoder {
        channels: u8,
        #[cfg(feature = "opus")]
        state: *mut c_void,
        #[cfg(not(feature = "opus"))]
        state: Box<opus1::OpusEncoder>,
    }

    // One thread at a time uses the encoder (castd's audio thread, a capture's).
    #[cfg(feature = "opus")]
    unsafe impl Send for OpusEncoder {}

    fn check_channels(channels: u8) -> Result<(), String> {
        match channels {
            1 | 2 => Ok(()),
            _ => Err(format!("opus codes 1 or 2 channels here, not {channels}")),
        }
    }

    impl OpusEncoder {
        /// An encoder of `channels` (1 or 2) for `application`, at `bitrate` bits per second.
        #[cfg(feature = "opus")]
        pub fn new(
            channels: u8,
            application: Application,
            bitrate: i32,
        ) -> Result<OpusEncoder, String> {
            check_channels(channels)?;
            // libopus's OPUS_APPLICATION_VOIP, _AUDIO and _RESTRICTED_LOWDELAY.
            let application: c_int = match application {
                Application::Voip => 2048,
                Application::Audio => 2049,
                Application::RestrictedLowDelay => 2051,
            };
            let mut err = 0;
            // SAFETY: libopus allocates the encoder; null on failure.
            let state = unsafe {
                opus_encoder_create(RATE as i32, c_int::from(channels), application, &mut err)
            };
            if state.is_null() {
                return Err(format!("opus init failed: {err}"));
            }
            // SAFETY: a live encoder and the request's one int argument.
            unsafe { opus_encoder_ctl(state, OPUS_SET_BITRATE_REQUEST, bitrate as c_int) };
            Ok(OpusEncoder { channels, state })
        }

        /// An encoder of `channels` (1 or 2) for `application`, at `bitrate` bits per second.
        #[cfg(not(feature = "opus"))]
        pub fn new(
            channels: u8,
            application: Application,
            bitrate: i32,
        ) -> Result<OpusEncoder, String> {
            const _: () = assert!(RATE == 48000, "opus1 is opened at 48 kHz");
            check_channels(channels)?;
            let mut enc = opus1::OpusEncoder::new(
                opus1::SampleRate::Hz48000,
                if channels == 1 {
                    opus1::Channels::Mono
                } else {
                    opus1::Channels::Stereo
                },
                match application {
                    Application::Voip => opus1::Application::Voip,
                    Application::Audio => opus1::Application::Audio,
                    Application::RestrictedLowDelay => opus1::Application::RestrictedLowDelay,
                },
            )
            .map_err(|e| format!("opus init failed: {e:?}"))?;
            if let Some(bps) = std::num::NonZeroU32::new(bitrate.max(6000) as u32) {
                enc.set_bitrate(opus1::Bitrate::BitsPerSecond(bps));
            }
            Ok(OpusEncoder {
                channels,
                state: Box::new(enc),
            })
        }

        pub fn channels(&self) -> u8 {
            self.channels
        }

        /// One frame of `frame` samples per channel (120 to 2880: 2.5 to 60 ms) from `pcm`, interleaved, into `out`;
        /// the packet's length, or None when `pcm` is short, the size is not one Opus codes, or the encoder failed.
        pub fn encode(&mut self, pcm: &[i16], frame: usize, out: &mut [u8]) -> Option<usize> {
            let samples = frame * usize::from(self.channels);
            if !FRAME_SIZES.contains(&frame) || pcm.len() < samples {
                return None;
            }
            self.encode_frame(&pcm[..samples], frame, out)
        }

        #[cfg(feature = "opus")]
        fn encode_frame(&mut self, pcm: &[i16], frame: usize, out: &mut [u8]) -> Option<usize> {
            // SAFETY: pcm holds a whole frame of this encoder's channels, out its stated length.
            let n = unsafe {
                opus_encode(
                    self.state,
                    pcm.as_ptr(),
                    frame as c_int,
                    out.as_mut_ptr(),
                    out.len() as i32,
                )
            };
            (n > 0).then_some(n as usize)
        }

        #[cfg(not(feature = "opus"))]
        fn encode_frame(&mut self, pcm: &[i16], frame: usize, out: &mut [u8]) -> Option<usize> {
            let n = self.state.encode_i16(pcm, frame, out).ok()?;
            (n > 0).then_some(n)
        }
    }

    #[cfg(feature = "opus")]
    impl Drop for OpusEncoder {
        fn drop(&mut self) {
            // SAFETY: the encoder opus_encoder_create made, dropped once.
            unsafe { opus_encoder_destroy(self.state) }
        }
    }

    /// Starts the audio thread (named `audio`) on `source`, Opus at `bitrate` bits per second.
    pub fn spawn(source: impl AudioSource, bitrate: i32, hub: Arc<Hub>) {
        let started = std::thread::Builder::new()
            .name("audio".into())
            .spawn(move || capture(source, bitrate, hub));
        if let Err(e) = started {
            log::error!("audio thread: {e}");
        }
    }

    fn capture(mut source: impl AudioSource, bitrate: i32, hub: Arc<Hub>) {
        let mut enc = match OpusEncoder::new(CHANNELS, Application::RestrictedLowDelay, bitrate) {
            Ok(e) => e,
            Err(e) => {
                log::error!("{e}");
                return;
            }
        };
        let mut pcm = vec![0i16; FRAME * CHANNELS as usize];
        let mut out = vec![0u8; 4000];
        let want = || {
            hub.clients
                .lock()
                .iter()
                .any(|c| c.audio.load(Ordering::Relaxed))
        };
        // allow(product-polling): retry backoff after the source failed to open (2 s, cut short when the last listener
        // leaves or the pipeline stops); otherwise it sleeps on the `listeners` bell until a viewer turns sound on.
        loop {
            // Until a viewer listens (at once if one does), or the pipeline stops.
            hub.listeners
                .wait_until(None, || hub.is_stopped() || want());
            // The pipeline stopped (`video::Video::stop`): so does the sound.
            if hub.is_stopped() {
                return;
            }
            if let Err(e) = source.open() {
                log::warn!("{e}; retrying");
                hub.listeners
                    .wait_until(Some(Duration::from_secs(2)), || hub.is_stopped() || !want());
                continue;
            }
            log::info!("audio capture started");
            let mut checked = 0u32;
            loop {
                if let Err(e) = source.read(&mut pcm) {
                    log::warn!("{e}");
                    break;
                }
                let captured = Instant::now();
                checked += 1;
                if checked.is_multiple_of(50) && (!want() || hub.is_stopped()) {
                    break;
                }
                if pcm.iter().all(|&s| s == 0) {
                    continue;
                }
                let Some(n) = enc.encode(&pcm, FRAME, &mut out) else {
                    continue;
                };
                let packet = Arc::new(Media {
                    header: Header {
                        kind: KIND_AUDIO,
                        ..Header::default()
                    },
                    captured,
                    payload: Bytes::copy_from_slice(&out[..n]),
                });
                for c in hub.clients.lock().iter() {
                    if c.audio.load(Ordering::Relaxed) && c.video.load(Ordering::Relaxed) {
                        c.send(Out::Media(packet.clone()));
                    }
                }
            }
            source.close();
            log::info!("audio capture stopped");
        }
    }

    #[cfg(test)]
    mod tests {
        use super::{Application, CHANNELS, FRAME, OpusEncoder};

        fn tone(frame: usize, channels: usize) -> Vec<i16> {
            (0..frame * channels)
                .map(|i| (((i / channels) as f32 * 0.06).sin() * 8000.0) as i16)
                .collect()
        }

        // A packet's duration from its TOC byte (RFC 6716 3.1), in half milliseconds: SILK's configs 0 to 11 are 10,
        // 20, 40 or 60 ms, hybrid's 12 to 15 are 10 or 20, CELT's 16 to 31 are 2.5, 5, 10 or 20.
        fn frame_ms_x2(toc: u8) -> u32 {
            let config = toc >> 3;
            match config {
                0..=11 => [20, 40, 80, 120][usize::from(config % 4)],
                12..=15 => [20, 40][usize::from(config % 2)],
                _ => [5, 10, 20, 40][usize::from(config % 4)],
            }
        }

        #[test]
        fn ten_ms_of_stereo_restricted_low_delay_encodes_as_castd_sends_it() {
            let mut enc =
                OpusEncoder::new(CHANNELS, Application::RestrictedLowDelay, 64_000).unwrap();
            let mut out = vec![0u8; 4000];
            let n = enc
                .encode(&tone(FRAME, 2), FRAME, &mut out)
                .expect("a packet");
            assert!(n > 10 && n < 400, "{n} bytes for 10 ms at 64 kbit/s");
            // CELT alone, fullband, 10 ms: config 30.
            assert_eq!(out[0] >> 3, 30, "CELT-only fullband 10 ms");
            assert_eq!(frame_ms_x2(out[0]), 20);
            assert_eq!(out[0] & 0b100, 0b100, "stereo");
        }

        #[test]
        fn twenty_ms_of_mono_audio_encodes_one_mono_packet_near_its_bitrate() {
            let mut enc = OpusEncoder::new(1, Application::Audio, 32_000).unwrap();
            assert_eq!(enc.channels(), 1);
            let mut out = vec![0u8; 4000];
            let mut total = 0;
            for _ in 0..50 {
                total += enc.encode(&tone(960, 1), 960, &mut out).expect("a packet");
                assert_eq!(out[0] & 0b100, 0, "mono");
                assert_eq!(
                    frame_ms_x2(out[0]),
                    40,
                    "a 20 ms packet, whichever mode coded it"
                );
            }
            // One second at 32 kbit/s is 4000 bytes; VBR lands near it.
            assert!(
                (2000..6000).contains(&total),
                "{total} bytes for 1 s at 32 kbit/s"
            );
        }

        #[test]
        fn a_short_buffer_a_size_opus_does_not_code_or_three_channels_is_refused() {
            assert!(OpusEncoder::new(3, Application::Audio, 32_000).is_err());
            let mut enc = OpusEncoder::new(2, Application::Audio, 64_000).unwrap();
            let mut out = vec![0u8; 4000];
            assert_eq!(enc.encode(&tone(960, 1), 960, &mut out), None);
            assert_eq!(enc.encode(&tone(1000, 2), 1000, &mut out), None);
        }

        #[cfg(not(feature = "opus"))]
        #[test]
        fn opus1s_packet_decodes_back_to_its_frame() {
            let mut enc = OpusEncoder::new(2, Application::Audio, 64_000).unwrap();
            let mut out = vec![0u8; 4000];
            let n = enc.encode(&tone(960, 2), 960, &mut out).expect("a packet");
            let mut dec =
                opus1::OpusDecoder::new(opus1::SampleRate::Hz48000, opus1::Channels::Stereo)
                    .unwrap();
            let mut back = vec![0f32; 960 * 2];
            assert_eq!(dec.decode(&out[..n], 960, &mut back).unwrap(), 960);
        }
    }
}
