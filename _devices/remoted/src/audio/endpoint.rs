//! An output's or a microphone's id among this computer's sources (`output:<endpoint>`, `mic:<endpoint>`): its name
//! slugged, then six hex digits of a SHA-256 of the OS's own id for it (Windows' endpoint id, the PulseAudio sink's or
//! source's name), as `microphone-array-realtek-r-audio-3f2a1c`. The OS's id is stable across restarts, so the id is
//! too; two devices of the same name stay apart by the hash. The contract's `DEVICE_AUDIO_ENDPOINT_ID`.

use std::fmt;

use sha2::{Digest, Sha256};

/// The slug's most characters: `[a-z0-9][a-z0-9-]{0,40}`.
const SLUG_MAX: usize = 41;
/// The hash's hex digits, after a `-`.
const HASH_HEX: usize = 6;
const MAX: usize = SLUG_MAX + 1 + HASH_HEX;

/// An endpoint id, held inline so a [`super::SourceId`] stays `Copy`.
#[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct EndpointId {
    len: u8,
    bytes: [u8; MAX],
}

impl EndpointId {
    /// The id of the device called `name` whose id with the OS is `os_id`.
    pub fn of(name: &str, os_id: &str) -> EndpointId {
        let digest = Sha256::digest(os_id.as_bytes());
        let hash: String = digest[..HASH_HEX / 2]
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        let id = format!("{}-{hash}", slug(name));
        EndpointId::parse(&id).expect("a slug and a hash make an endpoint id")
    }

    /// `^[a-z0-9][a-z0-9-]{0,40}-[0-9a-f]{6}$`, and nothing else.
    pub fn parse(text: &str) -> Option<EndpointId> {
        let bytes = text.as_bytes();
        if bytes.len() < 1 + 1 + HASH_HEX || bytes.len() > MAX {
            return None;
        }
        let (slug, tail) = bytes.split_at(bytes.len() - HASH_HEX - 1);
        let hash = &tail[1..];
        let slug_ok = slug[0].is_ascii_lowercase() || slug[0].is_ascii_digit();
        let slug_ok = slug_ok
            && slug
                .iter()
                .all(|&b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
        let hash_ok = tail[0] == b'-'
            && hash
                .iter()
                .all(|&b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
        if !(slug_ok && hash_ok) {
            return None;
        }
        let mut held = [0_u8; MAX];
        held[..bytes.len()].copy_from_slice(bytes);
        Some(EndpointId {
            len: bytes.len() as u8,
            bytes: held,
        })
    }

    pub fn as_str(&self) -> &str {
        std::str::from_utf8(&self.bytes[..usize::from(self.len)]).expect("parsed from ASCII")
    }
}

impl fmt::Display for EndpointId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl fmt::Debug for EndpointId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "EndpointId({})", self.as_str())
    }
}

/// A device's name as the id's first part: ASCII letters and digits lowercased, every run of anything else one `-`,
/// at most [`SLUG_MAX`] characters with no `-` at either end; `device` for a name with nothing of the kind.
fn slug(name: &str) -> String {
    let mut out = String::with_capacity(SLUG_MAX);
    let mut gap = false;
    for c in name.chars() {
        if c.is_ascii_alphanumeric() {
            if gap && !out.is_empty() {
                out.push('-');
            }
            gap = false;
            out.push(c.to_ascii_lowercase());
        } else {
            gap = true;
        }
        if out.len() >= SLUG_MAX {
            break;
        }
    }
    out.truncate(SLUG_MAX);
    let trimmed = out.trim_end_matches('-');
    if trimmed.is_empty() {
        "device".into()
    } else {
        trimmed.to_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_is_slugged_and_the_os_id_hashed_into_six_hex_digits() {
        let id = EndpointId::of(
            "Microphone Array (Realtek(R) Audio)",
            "{0.0.1.00000000}.{8d5c2b1e-0000-0000-0000-000000000001}",
        );
        let text = id.as_str();
        assert!(
            text.starts_with("microphone-array-realtek-r-audio-"),
            "{text}"
        );
        assert_eq!(text.len(), "microphone-array-realtek-r-audio-".len() + 6);
        assert_eq!(EndpointId::parse(text), Some(id));
        // Stable: the same device the same id, another device of the same name another.
        assert_eq!(
            id,
            EndpointId::of(
                "Microphone Array (Realtek(R) Audio)",
                "{0.0.1.00000000}.{8d5c2b1e-0000-0000-0000-000000000001}"
            )
        );
        assert_ne!(
            id,
            EndpointId::of(
                "Microphone Array (Realtek(R) Audio)",
                "{0.0.1.00000000}.{8d5c2b1e-0000-0000-0000-000000000002}"
            )
        );
        // The six digits are the SHA-256's first three bytes.
        let digest = Sha256::digest(b"alsa_input.usb-mic");
        assert_eq!(
            EndpointId::of("Blue Yeti", "alsa_input.usb-mic").as_str(),
            format!(
                "blue-yeti-{:02x}{:02x}{:02x}",
                digest[0], digest[1], digest[2]
            )
        );
    }

    #[test]
    fn a_long_odd_or_empty_name_still_makes_an_id_the_contract_takes() {
        assert_eq!(slug("  Speakers (2- USB Audio)  "), "speakers-2-usb-audio");
        assert_eq!(slug("Głośniki"), "g-o-niki");
        assert_eq!(slug("®™"), "device");
        let long = slug("Headphones with a remarkably long name from a vendor (Bluetooth)");
        assert!(long.len() <= SLUG_MAX && !long.ends_with('-'), "{long}");
        for name in [
            "",
            "-",
            "a",
            "x".repeat(200).as_str(),
            "Mikrofon (Realtek® Audio)",
        ] {
            let id = EndpointId::of(name, "os");
            assert_eq!(EndpointId::parse(id.as_str()), Some(id), "{name:?}");
        }
    }

    #[test]
    fn only_the_contracts_grammar_parses() {
        for refused in [
            "",
            "abc123",
            "-mic-abc123",
            "Mic-abc123",
            "mic-abc12",
            "mic-abc12g",
            "mic_abc123",
            "mic abc123",
            &format!("{}-abc123", "a".repeat(42)),
        ] {
            assert_eq!(EndpointId::parse(refused), None, "{refused}");
        }
        assert!(EndpointId::parse(&format!("{}-abc123", "a".repeat(41))).is_some());
        assert!(EndpointId::parse("0-000000").is_some());
    }
}
