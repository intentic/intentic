//! WHAT THIS COMPUTER IS TO THE APP: whether it runs Intentic OS, and whether the app is its screen. Facts read once and
//! changed by nothing here, which every layer may ask (layers.json); what the system does and can be told to do is os.rs's.

use std::ffi::OsStr;
use std::io::ErrorKind;
use std::path::PathBuf;
use std::sync::OnceLock;

/// Where Intentic OS keeps what this app reads of it: the record its image build writes, which only Intentic OS has, and
/// its own `ic`. Paths rather than constants so a test can point them at a folder of its own.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Image {
    pub release: PathBuf,
    pub ic: PathBuf,
}

impl Image {
    /// Where every Intentic OS image puts them.
    pub fn installed() -> Image {
        Image {
            release: PathBuf::from("/usr/lib/intentic-os/release.json"),
            ic: PathBuf::from("/usr/bin/ic"),
        }
    }

    /// This computer runs Intentic OS: the record is there, as `ic os` itself decides. Where there is no telling, it does if
    /// the app is its screen.
    pub fn present(&self) -> bool {
        match self.release.metadata() {
            Ok(record) => record.is_file(),
            Err(error) => error.kind() != ErrorKind::NotFound && kiosk(),
        }
    }
}

/// Whether this computer runs Intentic OS, read once: the record changes only with the image, which needs a restart.
pub fn is_intentic_os() -> bool {
    static PRESENT: OnceLock<bool> = OnceLock::new();
    *PRESENT.get_or_init(|| Image::installed().present())
}

/// `INTENTIC_KIOSK` as the desktop edition's session sets it: `1`, and nothing else, turns kiosk mode on. Pure.
fn kiosk_from(value: Option<&OsStr>) -> bool {
    value.is_some_and(|value| value == "1")
}

/// This app is the screen: the desktop edition's sway session started it full screen, with nothing behind it to go
/// back to, and restarts it if it exits. Read once, at the first ask.
pub fn kiosk() -> bool {
    static KIOSK: OnceLock<bool> = OnceLock::new();
    *KIOSK.get_or_init(|| kiosk_from(std::env::var_os("INTENTIC_KIOSK").as_deref()))
}

/// The OS image carries this app and updates it with everything else: in kiosk mode, and anywhere on Intentic OS.
pub fn image_carries_app() -> bool {
    kiosk() || is_intentic_os()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kiosk_mode_is_the_sessions_one_and_nothing_else() {
        assert!(kiosk_from(Some(OsStr::new("1"))));
        for other in ["", "0", "true", "yes", " 1", "1 "] {
            assert!(!kiosk_from(Some(OsStr::new(other))), "{other:?}");
        }
        assert!(!kiosk_from(None));
    }
}
