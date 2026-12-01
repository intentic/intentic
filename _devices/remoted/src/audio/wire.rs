//! `/audio/stream`'s body, byte for byte as `schemas/device-audio.ts` has it: frames of `u32 LE length | u8 type |
//! payload`, the length counting the type byte and the payload. The tests below hold the encoder to that file's
//! `DEVICE_AUDIO_TEST_VECTOR`, which the sandbox's decoder is held to as well.

use bytes::{BufMut, Bytes, BytesMut};
use serde::Serialize;

/// The body's media type.
pub const CONTENT_TYPE: &str = "application/vnd.intentic.audio-frames";

/// The coding, fixed for version 1: Opus at 48 kHz in 20 ms packets.
pub const SAMPLE_RATE: u32 = 48_000;
pub const FRAME_MS: u32 = 20;

/// No frame is longer, the header included.
pub const FRAME_MAX: usize = 64 * 1024;

const HELLO: u8 = 1;
const AUDIO: u8 = 2;
const TICK: u8 = 3;
const EVENT: u8 = 4;
const END: u8 = 5;

/// The first frame: what the stream is, and one reading of both clocks.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hello {
    pub v: u8,
    pub codec: &'static str,
    pub sample_rate: u32,
    pub channels: u8,
    pub frame_ms: u32,
    pub source: String,
    pub label: String,
    pub clock: Clock,
}

/// `monoNs` as a decimal string (a u64 does not fit a JSON number), `wallMs` since the epoch.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Clock {
    pub mono_ns: String,
    pub wall_ms: u64,
}

impl Hello {
    pub fn new(source: String, label: String, channels: u8, mono_ns: u64, wall_ms: u64) -> Hello {
        Hello {
            v: 1,
            codec: "opus",
            sample_rate: SAMPLE_RATE,
            channels,
            frame_ms: FRAME_MS,
            source,
            label,
            clock: Clock {
                mono_ns: mono_ns.to_string(),
                wall_ms,
            },
        }
    }
}

/// Something a reader should know mid-stream.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum Event {
    /// The output or microphone the source follows changed; the sound goes on from the new one.
    DeviceChanged {
        label: String,
    },
    /// The person at the computer paused: nothing is sent until `Resumed`, ticks included.
    Paused,
    Resumed,
    /// This much sound was captured and dropped because the stream could not keep up.
    Overrun {
        #[serde(rename = "droppedMs")]
        dropped_ms: u64,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum EndReason {
    /// The source's switch was turned off for this sandbox.
    Revoked,
    /// The source went away and would not come back (a program that ended, a device unplugged for good).
    Lost,
    /// remoted is stopping.
    Shutdown,
    /// Capture failed; `message` says how.
    Error,
}

/// The last frame.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct End {
    pub reason: EndReason,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

impl End {
    pub fn new(reason: EndReason, message: Option<String>) -> End {
        End { reason, message }
    }
}

fn frame(kind: u8, payload_len: usize, write: impl FnOnce(&mut BytesMut)) -> Bytes {
    let mut out = BytesMut::with_capacity(5 + payload_len);
    out.put_u32_le(1 + payload_len as u32);
    out.put_u8(kind);
    write(&mut out);
    debug_assert_eq!(out.len(), 5 + payload_len);
    out.freeze()
}

fn json_frame(kind: u8, value: &impl Serialize) -> Bytes {
    let json = serde_json::to_vec(value).expect("a frame's JSON serializes");
    frame(kind, json.len(), |out| out.put_slice(&json))
}

pub fn hello(hello: &Hello) -> Bytes {
    json_frame(HELLO, hello)
}

/// One Opus packet, `seq` counting the packets sent before it, its first sample captured at `mono_ns`.
pub fn audio(seq: u64, mono_ns: u64, packet: &[u8]) -> Bytes {
    frame(AUDIO, 16 + packet.len(), |out| {
        out.put_u64_le(seq);
        out.put_u64_le(mono_ns);
        out.put_slice(packet);
    })
}

/// Time passed with nothing sent.
pub fn tick(mono_ns: u64) -> Bytes {
    frame(TICK, 8, |out| out.put_u64_le(mono_ns))
}

pub fn event(event: &Event) -> Bytes {
    json_frame(EVENT, event)
}

pub fn end(end: &End) -> Bytes {
    json_frame(END, end)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex(bytes: &[u8]) -> String {
        bytes.iter().map(|b| format!("{b:02x}")).collect()
    }

    fn json_of(frame: &[u8], kind: u8) -> String {
        let len = u32::from_le_bytes(frame[..4].try_into().unwrap()) as usize;
        assert_eq!(
            len,
            frame.len() - 4,
            "the length counts the type and the payload"
        );
        assert_eq!(frame[4], kind);
        String::from_utf8(frame[5..].to_vec()).unwrap()
    }

    // schemas/device-audio.ts DEVICE_AUDIO_TEST_VECTOR, byte for byte.
    #[test]
    fn the_contracts_test_vector_is_reproduced_byte_for_byte() {
        let hello = hello(&Hello::new(
            "output".into(),
            "Speakers".into(),
            1,
            1_000_000_000,
            1_764_590_400_000,
        ));
        // As `JSON.stringify(DEVICE_AUDIO_TEST_VECTOR.hello)` writes it: the schema's key order, integers bare.
        let json = r#"{"v":1,"codec":"opus","sampleRate":48000,"channels":1,"frameMs":20,"source":"output","label":"Speakers","clock":{"monoNs":"1000000000","wallMs":1764590400000}}"#;
        assert_eq!(json_of(&hello, 1), json);
        assert_eq!(&hello[..4], &(json.len() as u32 + 1).to_le_bytes());
        assert_eq!(
            hex(&audio(7, 1_000_000_000, &[0xf8, 0xff, 0xfe])),
            "1400000002070000000000000000ca9a3b00000000f8fffe"
        );
        assert_eq!(hex(&tick(2_000_000_000)), "09000000030094357700000000");
        let end = end(&End::new(EndReason::Revoked, None));
        assert_eq!(json_of(&end, 5), r#"{"reason":"revoked"}"#);
    }

    #[test]
    fn events_and_ends_say_the_contracts_words() {
        let words = |e: &Event| json_of(&event(e), 4);
        assert_eq!(words(&Event::Paused), r#"{"kind":"paused"}"#);
        assert_eq!(words(&Event::Resumed), r#"{"kind":"resumed"}"#);
        assert_eq!(
            words(&Event::Overrun { dropped_ms: 40 }),
            r#"{"kind":"overrun","droppedMs":40}"#
        );
        assert_eq!(
            words(&Event::DeviceChanged {
                label: "Headphones".into()
            }),
            r#"{"kind":"device-changed","label":"Headphones"}"#
        );
        assert_eq!(
            json_of(&end(&End::new(EndReason::Error, Some("gone".into()))), 5),
            r#"{"reason":"error","message":"gone"}"#
        );
    }
}
