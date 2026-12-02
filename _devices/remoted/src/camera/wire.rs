//! `/camera/stream`'s body, byte for byte as `schemas/device-camera.ts` has it: frames of `u32 LE length | u8 type |
//! payload`, the length counting the type byte and the payload, as the sound's are. The tests below hold the encoder to
//! that file's `DEVICE_CAMERA_TEST_VECTOR`, which the sandbox's decoder is held to as well.

use bytes::{BufMut, Bytes, BytesMut};
use serde::Serialize;

/// The body's media type.
pub const CONTENT_TYPE: &str = "application/vnd.intentic.camera-frames";

/// A snapshot's capture time, `<monoNs> <wallMs>`.
pub const CAPTURED_HEADER: &str = "x-intentic-captured";

/// No frame is longer, the header included: a 4K MJPEG frame at high quality fits with room to spare.
pub const FRAME_MAX: usize = 8 * 1024 * 1024;

/// `seq` and `monoNs`, before a frame's JPEG.
pub const PICTURE_HEADER: usize = 16;

const HELLO: u8 = 1;
const FRAME: u8 = 2;
const TICK: u8 = 3;
const EVENT: u8 = 4;
const END: u8 = 5;

/// The first frame: what the stream is, the format it is captured in, and one reading of both clocks.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Hello {
    pub v: u8,
    pub codec: &'static str,
    pub camera: String,
    pub label: String,
    pub width: u32,
    pub height: u32,
    #[serde(serialize_with = "js_number")]
    pub fps: f64,
    pub clock: Clock,
}

/// A number as JavaScript writes it: a whole one bare (`30`, not serde's `30.0`), so the hello is the contract's bytes.
pub fn js_number<S: serde::Serializer>(value: &f64, serializer: S) -> Result<S::Ok, S::Error> {
    if value.fract() == 0.0 && value.abs() < 9.0e15 {
        serializer.serialize_i64(*value as i64)
    } else {
        serializer.serialize_f64(*value)
    }
}

/// `monoNs` as a decimal string (a u64 does not fit a JSON number), `wallMs` since the epoch.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Clock {
    pub mono_ns: String,
    pub wall_ms: u64,
}

impl Hello {
    pub fn new(
        camera: String,
        label: String,
        (width, height, fps): (u32, u32, f64),
        mono_ns: u64,
        wall_ms: u64,
    ) -> Hello {
        Hello {
            v: 1,
            codec: "jpeg",
            camera,
            label,
            width,
            height,
            fps,
            clock: Clock {
                mono_ns: mono_ns.to_string(),
                wall_ms,
            },
        }
    }
}

/// Something a reader should know mid-stream.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum Event {
    /// The person at the computer paused: capture is closed, nothing is sent until `Resumed`, ticks included.
    Paused,
    Resumed,
    /// The camera came back at another size.
    FormatChanged {
        width: u32,
        height: u32,
        #[serde(serialize_with = "js_number")]
        fps: f64,
    },
    /// A control changed, by this sandbox or another.
    ControlsChanged,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum EndReason {
    /// `seeCamera` was turned off for this sandbox.
    Revoked,
    /// The camera went away and would not come back.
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

/// Whether a JPEG of this many bytes fits in one frame.
pub fn fits(jpeg_len: usize) -> bool {
    5 + PICTURE_HEADER + jpeg_len <= FRAME_MAX
}

/// One picture: `seq` counting the frames its capture took, captured at `mono_ns`.
pub fn picture(seq: u64, mono_ns: u64, jpeg: &[u8]) -> Bytes {
    frame(FRAME, PICTURE_HEADER + jpeg.len(), |out| {
        out.put_u64_le(seq);
        out.put_u64_le(mono_ns);
        out.put_slice(jpeg);
    })
}

/// Time passed with no frame.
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

    // schemas/device-camera.ts DEVICE_CAMERA_TEST_VECTOR, byte for byte.
    #[test]
    fn the_contracts_test_vector_is_reproduced_byte_for_byte() {
        let hello = hello(&Hello::new(
            "asus-fhd-webcam-3f2a1c".into(),
            "ASUS FHD webcam".into(),
            (1280, 720, 30.0),
            1_000_000_000,
            1_764_590_400_000,
        ));
        // As `JSON.stringify(DEVICE_CAMERA_TEST_VECTOR.hello)` writes it: the schema's key order, whole numbers bare.
        let json = r#"{"v":1,"codec":"jpeg","camera":"asus-fhd-webcam-3f2a1c","label":"ASUS FHD webcam","width":1280,"height":720,"fps":30,"clock":{"monoNs":"1000000000","wallMs":1764590400000}}"#;
        assert_eq!(json_of(&hello, 1), json);
        assert_eq!(&hello[..4], &(json.len() as u32 + 1).to_le_bytes());
        assert_eq!(
            hex(&picture(3, 1_000_000_000, &[0xff, 0xd8, 0xff, 0xd9])),
            "15000000020300000000000000".to_owned() + "00ca9a3b00000000" + "ffd8ffd9"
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
            words(&Event::ControlsChanged),
            r#"{"kind":"controls-changed"}"#
        );
        assert_eq!(
            words(&Event::FormatChanged {
                width: 640,
                height: 480,
                fps: 15.0
            }),
            r#"{"kind":"format-changed","width":640,"height":480,"fps":15}"#
        );
        assert_eq!(
            words(&Event::FormatChanged {
                width: 640,
                height: 480,
                fps: 7.5
            }),
            r#"{"kind":"format-changed","width":640,"height":480,"fps":7.5}"#
        );
        assert_eq!(
            json_of(
                &end(&End::new(EndReason::Lost, Some("unplugged".into()))),
                5
            ),
            r#"{"reason":"lost","message":"unplugged"}"#
        );
    }

    #[test]
    fn a_frame_too_big_for_the_wire_is_said_so() {
        assert!(fits(FRAME_MAX - 5 - PICTURE_HEADER));
        assert!(!fits(FRAME_MAX - 5 - PICTURE_HEADER + 1));
    }
}
