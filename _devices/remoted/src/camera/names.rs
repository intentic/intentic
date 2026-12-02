//! Windows' words for a camera turned into the contract's, pure so they are tested on any OS: its controls
//! (`IAMVideoProcAmp` and `IAMCameraControl` properties, by their KS numbers), its native subtypes (by the FOURCC that
//! is a Media Foundation video subtype GUID's first field), whether it is an infrared camera, the device path its id
//! hashes, and what the camera privacy setting says.

use super::platform::{ControlType, Encoding, Kind, MenuOption};

/// Which of the media source's two control interfaces a control is on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Interface {
    ProcAmp,
    CameraControl,
}

/// One control a Windows camera may have: its interface and property, and the contract's id, label and unit.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WinControl {
    pub interface: Interface,
    pub property: i32,
    pub id: &'static str,
    pub label: &'static str,
    pub unit: Option<&'static str>,
}

const fn proc_amp(
    property: i32,
    id: &'static str,
    label: &'static str,
    unit: Option<&'static str>,
) -> WinControl {
    WinControl {
        interface: Interface::ProcAmp,
        property,
        id,
        label,
        unit,
    }
}

const fn camera(
    property: i32,
    id: &'static str,
    label: &'static str,
    unit: Option<&'static str>,
) -> WinControl {
    WinControl {
        interface: Interface::CameraControl,
        property,
        id,
        label,
        unit,
    }
}

/// Every control a Windows camera may answer, in the order listed: `VideoProcAmp_*` (0 to 9, and KS's power-line
/// frequency at 13, which the interface passes on), then `CameraControl_*` (0 to 6), with the units the SDK documents.
pub const WINDOWS_CONTROLS: [WinControl; 18] = [
    proc_amp(0, "brightness", "Brightness", None),
    proc_amp(1, "contrast", "Contrast", None),
    proc_amp(2, "hue", "Hue", Some("degrees")),
    proc_amp(3, "saturation", "Saturation", None),
    proc_amp(4, "sharpness", "Sharpness", None),
    proc_amp(5, "gamma", "Gamma", None),
    proc_amp(6, "color-enable", "Color enable", None),
    proc_amp(7, "white-balance", "White balance", Some("K")),
    proc_amp(8, "backlight-compensation", "Backlight compensation", None),
    proc_amp(9, "gain", "Gain", None),
    proc_amp(13, "power-line-frequency", "Power line frequency", None),
    camera(0, "pan", "Pan", Some("degrees")),
    camera(1, "tilt", "Tilt", Some("degrees")),
    camera(2, "roll", "Roll", Some("degrees")),
    camera(3, "zoom", "Zoom", Some("mm")),
    camera(4, "exposure", "Exposure", Some("log2 s")),
    camera(5, "iris", "Iris", Some("f-stop × 10")),
    camera(6, "focus", "Focus", Some("mm")),
];

/// The Windows control of a contract id.
pub fn windows_control(id: &str) -> Option<&'static WinControl> {
    WINDOWS_CONTROLS.iter().find(|control| control.id == id)
}

/// How a Windows control is set: power-line frequency from a menu, a 0-to-1 switch as a boolean, the rest a range.
pub fn windows_control_type(id: &str, min: i64, max: i64) -> ControlType {
    if id == "power-line-frequency" {
        ControlType::Menu
    } else if min == 0 && max == 1 {
        ControlType::Boolean
    } else {
        ControlType::Range
    }
}

/// The power-line menu's choices within the camera's range: 0 disabled, 1 50 Hz, 2 60 Hz, 3 auto.
pub fn power_line_options(min: i64, max: i64) -> Vec<MenuOption> {
    [(0, "Disabled"), (1, "50 Hz"), (2, "60 Hz"), (3, "Auto")]
        .into_iter()
        .filter(|(value, _)| (min..=max).contains(value))
        .map(|(value, label)| MenuOption {
            value,
            label: label.into(),
        })
        .collect()
}

/// The raw layouts remoted encodes, by subtype.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Layout {
    Jpeg,
    Yuy2,
    Nv12,
    Gray,
}

/// A native subtype remoted takes, by its FOURCC, best first within each encoding (the camera's JPEG; YUY2's one plane
/// over NV12's two; an infrared camera's grey), with its place in that order.
pub fn subtype(fourcc: u32) -> Option<(Encoding, Layout, u8)> {
    match &fourcc.to_le_bytes() {
        b"MJPG" => Some((Encoding::Mjpeg, Layout::Jpeg, 0)),
        b"YUY2" => Some((Encoding::Raw, Layout::Yuy2, 0)),
        b"NV12" => Some((Encoding::Raw, Layout::Nv12, 1)),
        // D3DFMT_L8, MFVideoFormat_L8's first field.
        [0x32, 0, 0, 0] => Some((Encoding::Raw, Layout::Gray, 2)),
        _ => None,
    }
}

/// An infrared camera, from where Windows lists it: Windows Hello's are sensor cameras
/// (`KSCATEGORY_SENSOR_CAMERA`), named for it ("ASUS IR camera", "Integrated IR Camera", a depth one).
pub fn windows_kind(name: &str, sensor_camera: bool) -> Kind {
    let lower = name.to_lowercase();
    let words: Vec<&str> = lower.split(|c: char| !c.is_ascii_alphanumeric()).collect();
    let infrared = words
        .iter()
        .any(|w| matches!(*w, "ir" | "infrared" | "depth"));
    if infrared
        || (sensor_camera
            && !words
                .iter()
                .any(|w| matches!(*w, "rgb" | "color" | "colour")))
    {
        Kind::Infrared
    } else {
        Kind::Color
    }
}

/// The device a symbolic link is an interface of: the link without its interface class (`#{guid}\global`), so a camera
/// Windows lists under two categories (a video camera and a sensor camera) is one camera with one id.
pub fn windows_device_path(link: &str) -> String {
    let lower = link.to_lowercase();
    match lower.rfind("#{") {
        Some(at) => lower[..at].to_owned(),
        None => lower,
    }
}

/// What Windows' camera privacy settings (CapabilityAccessManager's ConsentStore `webcam` values) leave remoted, as a
/// reason it may not open a camera; None where every one allows it (or says nothing).
pub fn consent_reason(
    device: Option<&str>,
    user: Option<&str>,
    desktop_apps: Option<&str>,
) -> Option<String> {
    let denied = |value: Option<&str>| value.is_some_and(|v| v.eq_ignore_ascii_case("deny"));
    if denied(device) {
        Some("camera access is off for this computer (Settings > Privacy & security > Camera > Camera access)".into())
    } else if denied(user) {
        Some("camera access is off for this user (Settings > Privacy & security > Camera > Camera access)".into())
    } else if denied(desktop_apps) {
        Some(
            "\"Let desktop apps access your camera\" is off (Settings > Privacy & security > Camera)".into(),
        )
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_controls_carry_the_contracts_ids_once_each() {
        let mut ids: Vec<&str> = WINDOWS_CONTROLS.iter().map(|c| c.id).collect();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids.len(), WINDOWS_CONTROLS.len());
        let exposure = windows_control("exposure").unwrap();
        assert_eq!(
            (exposure.interface, exposure.property, exposure.unit),
            (Interface::CameraControl, 4, Some("log2 s"))
        );
        let focus = windows_control("focus").unwrap();
        assert_eq!(
            (focus.interface, focus.property),
            (Interface::CameraControl, 6)
        );
        let gain = windows_control("gain").unwrap();
        assert_eq!((gain.interface, gain.property), (Interface::ProcAmp, 9));
        assert_eq!(
            windows_control("power-line-frequency").unwrap().property,
            13
        );
        assert!(windows_control("led").is_none());
        // Every id is one the contract's pattern takes.
        assert!(
            WINDOWS_CONTROLS
                .iter()
                .all(|c| c.id.bytes().all(|b| b.is_ascii_lowercase() || b == b'-'))
        );
    }

    #[test]
    fn a_windows_controls_type_and_menu_follow_its_range() {
        assert_eq!(
            windows_control_type("backlight-compensation", 0, 1),
            ControlType::Boolean
        );
        assert_eq!(
            windows_control_type("backlight-compensation", 0, 2),
            ControlType::Range
        );
        assert_eq!(
            windows_control_type("power-line-frequency", 0, 2),
            ControlType::Menu
        );
        let labels: Vec<String> = power_line_options(1, 2)
            .into_iter()
            .map(|o| o.label)
            .collect();
        assert_eq!(labels, ["50 Hz", "60 Hz"]);
        assert_eq!(power_line_options(0, 3).len(), 4);
    }

    #[test]
    fn subtypes_by_fourcc_put_the_cameras_jpeg_first_and_leave_the_rest_out() {
        let fourcc = |code: &[u8; 4]| u32::from_le_bytes(*code);
        assert_eq!(
            subtype(0x4750_4a4d),
            Some((Encoding::Mjpeg, Layout::Jpeg, 0))
        );
        assert_eq!(
            subtype(fourcc(b"YUY2")),
            Some((Encoding::Raw, Layout::Yuy2, 0))
        );
        assert_eq!(
            subtype(fourcc(b"NV12")),
            Some((Encoding::Raw, Layout::Nv12, 1))
        );
        assert_eq!(subtype(0x32), Some((Encoding::Raw, Layout::Gray, 2)));
        assert_eq!(subtype(fourcc(b"H264")), None);
        assert_eq!(subtype(20), None, "RGB24 is not taken");
    }

    #[test]
    fn windows_hellos_camera_is_infrared_and_a_webcam_colour() {
        assert_eq!(windows_kind("ASUS IR camera", true), Kind::Infrared);
        assert_eq!(windows_kind("Integrated IR Camera", false), Kind::Infrared);
        assert_eq!(windows_kind("ASUS FHD webcam", false), Kind::Color);
        assert_eq!(windows_kind("HD Pro Webcam C920", false), Kind::Color);
        assert_eq!(windows_kind("Intel RealSense Depth", true), Kind::Infrared);
        assert_eq!(windows_kind("Front RGB sensor", true), Kind::Color);
        assert_eq!(
            windows_kind("Irene's camera", false),
            Kind::Color,
            "IR as a word, not a prefix"
        );
    }

    #[test]
    fn one_device_under_two_categories_is_one_path() {
        let video = r"\\?\USB#VID_13D3&PID_56EB&MI_00#6&2b9c7f6e&0&0000#{e5323777-f976-4f5b-9b55-b94699c46e44}\GLOBAL";
        let sensor = r"\\?\usb#vid_13d3&pid_56eb&mi_00#6&2b9c7f6e&0&0000#{24e552d7-6523-47f7-a647-d3465bf1f5ca}\global";
        assert_eq!(windows_device_path(video), windows_device_path(sensor));
        assert_eq!(
            windows_device_path(video),
            r"\\?\usb#vid_13d3&pid_56eb&mi_00#6&2b9c7f6e&0&0000"
        );
        assert_eq!(windows_device_path("plain"), "plain");
    }

    #[test]
    fn the_privacy_settings_say_which_one_refuses() {
        assert_eq!(
            consent_reason(Some("Allow"), Some("Allow"), Some("Allow")),
            None
        );
        assert_eq!(consent_reason(None, None, None), None);
        assert!(
            consent_reason(Some("Deny"), Some("Allow"), None)
                .unwrap()
                .contains("this computer")
        );
        assert!(
            consent_reason(None, Some("Deny"), None)
                .unwrap()
                .contains("this user")
        );
        assert!(
            consent_reason(None, Some("Allow"), Some("Deny"))
                .unwrap()
                .contains("desktop apps")
        );
    }
}
