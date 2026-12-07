//! One capture's thread: opens its source, reads it 10 ms at a time, stamps and encodes each 20 ms once per channel
//! count its readers asked for, and hands every reader its packets without ever waiting for one. While the person at
//! the computer has paused, the source is closed (nothing is captured at all); a source that fails is opened again a
//! few times (a device unplugged is followed to the new default) before its readers hear `lost`. It ends once nobody
//! reads it.

use std::sync::Arc;
use std::time::Duration;

use bytes::Bytes;
use cast_core::audio::{Application, CHANNELS, FRAME, OpusEncoder};

use super::clock::{Stamper, mono_ns};
use super::wire::{End, EndReason, Event};
use super::{Capture, Hearing, Opened, Opening, Packet, Reader};

/// Samples per channel in one packet: 20 ms at 48 kHz.
const PACKET: usize = 960;
const PACKET_NS: u64 = 20_000_000;

/// The bitrate of a mono and of a stereo stream: speech and most music at transcription quality.
const MONO_BPS: i32 = 32_000;
const STEREO_BPS: i32 = 64_000;

/// How many times, a second apart, a failed source is opened again before its readers hear `lost`.
const REOPEN_TRIES: u32 = 5;

/// How often a capture looks whether anyone still reads it: every this many 10 ms reads.
const LOOK_EVERY_READS: u64 = 10;

pub(super) fn spawn(hearing: Arc<Hearing>, capture: Arc<Capture>, opened: Opened) {
    let (on_thread, held) = (capture.clone(), hearing.clone());
    let started = std::thread::Builder::new()
        .name(format!("hear-{}", capture.key.source))
        .spawn(move || run(&held, &on_thread, opened));
    if let Err(e) = started {
        capture.opening.send_replace(Opening::Failed(format!(
            "the capture thread did not start: {e}"
        )));
        hearing.retire(&capture, true);
    }
}

/// What came of opening a source again.
enum Reopened {
    Open,
    /// The person paused meanwhile: it stays closed.
    Paused,
    /// Nobody reads it any more.
    Idle,
    Lost(String),
}

/// The encoders of the channel counts being read, made on the first reader of each and dropped after the last.
#[derive(Default)]
struct Encoders {
    mono: Option<OpusEncoder>,
    stereo: Option<OpusEncoder>,
}

impl Encoders {
    fn get(&mut self, channels: u8) -> Result<&mut OpusEncoder, String> {
        let (slot, bps) = if channels == 1 {
            (&mut self.mono, MONO_BPS)
        } else {
            (&mut self.stereo, STEREO_BPS)
        };
        if slot.is_none() {
            *slot = Some(OpusEncoder::new(channels, Application::Audio, bps)?);
        }
        Ok(slot.as_mut().expect("made just above"))
    }
}

/// 20 ms of stereo built from two reads.
struct Framer {
    pcm: Vec<i16>,
    filled: usize,
}

impl Framer {
    fn new() -> Framer {
        Framer {
            pcm: vec![0; PACKET * CHANNELS as usize],
            filled: 0,
        }
    }

    /// The 10 ms just read, appended; the whole 20 ms once it is.
    fn push(&mut self, read: &[i16]) -> Option<&[i16]> {
        if self.filled == self.pcm.len() {
            self.filled = 0;
        }
        self.pcm[self.filled..self.filled + read.len()].copy_from_slice(read);
        self.filled += read.len();
        (self.filled == self.pcm.len()).then_some(&self.pcm[..])
    }

    fn reset(&mut self) {
        self.filled = 0;
    }
}

/// Left and right averaged.
fn downmix(stereo: &[i16], mono: &mut [i16]) {
    for (out, [left, right]) in mono.iter_mut().zip(stereo.as_chunks::<2>().0) {
        *out = ((i32::from(*left) + i32::from(*right)) / 2) as i16;
    }
}

fn run(hearing: &Arc<Hearing>, capture: &Arc<Capture>, opened: Opened) {
    let Opened {
        mut source,
        relabel,
        ..
    } = opened;
    let name = capture.key.source;
    if let Err(e) = source.open() {
        log::warn!("hearing {name}: the capture did not open: {e}");
        // Out of the hub and the status before the failure is told: the stream answering it finds it gone.
        hearing.retire(capture, true);
        capture.opening.send_replace(Opening::Failed(e));
        return;
    }
    capture.opening.send_replace(Opening::Open);
    log::info!("hearing {name}: capturing {:?}", capture.label());
    let mut read = vec![0_i16; FRAME * CHANNELS as usize];
    let mut framer = Framer::new();
    let mut stamper = Stamper::new(source.backlog_ns());
    let mut encoders = Encoders::default();
    let mut mono = vec![0_i16; PACKET];
    let mut out = vec![0_u8; 4000];
    let mut open = true;
    let mut reads = 0_u64;
    let end = loop {
        reads += 1;
        let paused = hearing.paused();
        if (paused || reads.is_multiple_of(LOOK_EVERY_READS)) && hearing.retire(capture, false) {
            break None;
        }
        if paused {
            if open {
                source.close();
                open = false;
                log::info!("hearing {name}: paused by the person at this computer");
            }
            hearing.wait_out_pause(capture);
            continue;
        }
        if !open {
            match reopen(&mut *source, hearing, capture, &relabel) {
                Reopened::Open => open = true,
                Reopened::Paused => continue,
                // Out of the hub and the status, as the read loop's own look retires it: a capture left in either is
                // shown as listening, and a stream joining it would get no thread and hear only ticks.
                Reopened::Idle if hearing.retire(capture, false) => break None,
                // A stream joined since it looked: open it for that one.
                Reopened::Idle => continue,
                Reopened::Lost(e) => break Some(End::new(EndReason::Lost, Some(e))),
            }
            stamper.reset();
            framer.reset();
            continue;
        }
        if let Err(e) = source.read(&mut read) {
            log::warn!("hearing {name}: {e}; opening it again");
            source.close();
            open = false;
            continue;
        }
        let Some(frame) = framer.push(&read) else {
            continue;
        };
        let stamp = stamper.stamp(mono_ns(), PACKET_NS);
        let at = stamp.at;
        let silent = frame.iter().all(|&s| s == 0);
        // Sound lost is told only where sound came back: a timeline behind the clock across silence is a source
        // handing out its quiet slower than real time (Windows' loopback makes up silence while nothing plays, at its
        // timer's 15.6 ms grain), not sound anyone missed. The end-to-end run on rog showed 24 such "gaps" before the
        // first word.
        if stamp.lost_ns > 0 && !silent {
            // The source dropped sound while this thread was not scheduled: every reader is told how much, so the
            // sandbox marks it a gap rather than joining the two sides of it.
            let dropped_ms = stamp.lost_ns / 1_000_000;
            log::warn!(
                "hearing {name}: {dropped_ms} ms of sound dropped by the source while capture was not reading"
            );
            for reader in capture.readers() {
                reader.tell(Event::Overrun { dropped_ms });
            }
        }
        // Silence is not sent: a jump in monoNs is time with nothing to hear, and ticks say the stream lives.
        if silent {
            continue;
        }
        let readers = capture.readers();
        if let Err(e) = send(&readers, frame, at, &mut encoders, &mut mono, &mut out) {
            break Some(End::new(EndReason::Error, Some(e)));
        }
    };
    if open {
        source.close();
    }
    if let Some(end) = end {
        log::warn!(
            "hearing {name}: ended ({:?}{})",
            end.reason,
            end.message
                .as_deref()
                .map(|m| format!(": {m}"))
                .unwrap_or_default()
        );
        hearing.retire(capture, true);
        for reader in capture.readers() {
            reader.end(end.clone());
        }
    }
    log::info!("hearing {name}: capture closed");
}

/// One 20 ms frame to every reader, encoded once per channel count among them.
fn send(
    readers: &[Arc<Reader>],
    frame: &[i16],
    at: u64,
    encoders: &mut Encoders,
    mono: &mut [i16],
    out: &mut [u8],
) -> Result<(), String> {
    for channels in [1_u8, 2] {
        let mut asked = readers.iter().filter(|r| r.channels == channels).peekable();
        if asked.peek().is_none() {
            // Nobody hears this count now: the next one to start a fresh encoder.
            *(if channels == 1 {
                &mut encoders.mono
            } else {
                &mut encoders.stereo
            }) = None;
            continue;
        }
        let pcm = if channels == 1 {
            downmix(frame, mono);
            &*mono
        } else {
            frame
        };
        let Some(n) = encoders.get(channels)?.encode(pcm, PACKET, out) else {
            continue;
        };
        let packet = Packet {
            mono_ns: at,
            data: Bytes::copy_from_slice(&out[..n]),
        };
        for reader in asked {
            reader.push(packet.clone());
        }
    }
    Ok(())
}

/// Opens a source that failed or was paused again, a second between tries; a new label is said to every reader.
fn reopen(
    source: &mut dyn cast_core::audio::AudioSource,
    hearing: &Hearing,
    capture: &Arc<Capture>,
    relabel: &Option<Box<dyn Fn() -> Option<String> + Send>>,
) -> Reopened {
    let mut last = String::new();
    // allow(product-polling): a retry backoff after the source failed, five tries a second apart, before its streams
    // end `lost` (the contract's promise).
    for attempt in 0..REOPEN_TRIES {
        if attempt > 0 {
            std::thread::sleep(Duration::from_secs(1));
        }
        if capture.readers().is_empty() {
            return Reopened::Idle;
        }
        if hearing.paused() {
            return Reopened::Paused;
        }
        match source.open() {
            Ok(()) => {
                if let Some(label) = relabel.as_ref().and_then(|relabel| relabel())
                    && label != capture.label()
                {
                    log::info!("hearing {}: now {label:?}", capture.key.source);
                    *capture.label.lock().expect("capture poisoned") = label.clone();
                    hearing.publish(capture);
                    for reader in capture.readers() {
                        reader.tell(Event::DeviceChanged {
                            label: label.clone(),
                        });
                    }
                }
                return Reopened::Open;
            }
            Err(e) => last = e,
        }
    }
    Reopened::Lost(last)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn two_reads_make_a_frame_and_the_next_read_starts_another() {
        let mut framer = Framer::new();
        let half = vec![1_i16; FRAME * CHANNELS as usize];
        assert!(framer.push(&half).is_none());
        assert_eq!(framer.push(&half).map(<[i16]>::len), Some(PACKET * 2));
        assert!(framer.push(&half).is_none());
    }

    #[test]
    fn a_mono_stream_hears_both_channels_averaged() {
        let mut mono = [0_i16; 2];
        downmix(&[100, 300, i16::MAX, i16::MAX], &mut mono);
        assert_eq!(mono, [200, i16::MAX]);
    }

    #[test]
    fn a_20ms_packet_is_encoded_once_per_channel_count_and_reaches_only_its_readers() {
        let reader = |id, channels| {
            Arc::new(Reader {
                id,
                uplink: "a".into(),
                channels,
                since: 0,
                inbox: std::sync::Mutex::new(super::super::Inbox::default()),
                wake: tokio::sync::Notify::new(),
            })
        };
        let readers = [reader(1, 1), reader(2, 2), reader(3, 1)];
        let frame: Vec<i16> = (0..PACKET * 2)
            .map(|i| (((i / 2) as f32 * 0.05).sin() * 6000.0) as i16)
            .collect();
        let mut encoders = Encoders::default();
        let (mut mono, mut out) = (vec![0; PACKET], vec![0; 4000]);
        send(&readers, &frame, 77, &mut encoders, &mut mono, &mut out).unwrap();
        let taken: Vec<_> = readers.iter().map(|r| r.take().packets).collect();
        assert!(taken.iter().all(|p| p.len() == 1 && p[0].mono_ns == 77));
        // The TOC byte's stereo bit (RFC 6716 3.1).
        assert_eq!(taken[0][0].data[0] & 0b100, 0);
        assert_eq!(taken[1][0].data[0] & 0b100, 0b100);
        assert_eq!(
            taken[0][0].data, taken[2][0].data,
            "one encode for both mono readers"
        );
        assert!(encoders.mono.is_some() && encoders.stereo.is_some());
        send(
            &readers[..1],
            &frame,
            97,
            &mut encoders,
            &mut mono,
            &mut out,
        )
        .unwrap();
        assert!(encoders.stereo.is_none(), "dropped with its last reader");
    }
}
