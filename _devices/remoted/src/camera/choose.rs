//! The choices the contract makes for every OS alike: a camera's id, the native format a stream asks for, and whether a
//! control set can be taken whole. Pure, so each is tested without a camera.

use sha2::{Digest, Sha256};

use super::platform::{Control, ControlType, Encoding, Format, Formats, Setting};

/// A camera's id: its name made a slug, then six hex digits of a hash of the OS's own path for it (the Windows symbolic
/// link, the Linux `/dev/v4l/by-path` link), stable across restarts and replugs into the same port. The contract's
/// `^[a-z0-9][a-z0-9-]{0,40}-[0-9a-f]{6}$`.
pub fn camera_id(name: &str, os_path: &str) -> String {
    let mut slug = slugged(name);
    slug.truncate(41);
    let slug = slug.trim_end_matches('-');
    let slug = if slug.is_empty() { "camera" } else { slug };
    // Lowercased first: Windows' symbolic links are case-insensitive, and an OS may hand back either case.
    let hash = Sha256::digest(os_path.to_lowercase().as_bytes());
    format!("{slug}-{:02x}{:02x}{:02x}", hash[0], hash[1], hash[2])
}

/// A name in lowercase ASCII letters and digits with single hyphens between words, a Latin letter's accents dropped
/// ("Urządzenie użytkownika" is `urzadzenie-uzytkownika`) and any other character a word break.
pub fn slugged(name: &str) -> String {
    let mut slug = String::new();
    let mut gap = false;
    for c in name.chars().flat_map(char::to_lowercase) {
        let folded = if c.is_ascii_alphanumeric() {
            None
        } else {
            match fold(c) {
                Some(ascii) => Some(ascii),
                None => {
                    gap = true;
                    continue;
                }
            }
        };
        if gap && !slug.is_empty() {
            slug.push('-');
        }
        gap = false;
        match folded {
            Some(ascii) => slug.push_str(ascii),
            None => slug.push(c),
        }
    }
    slug
}

/// A lowercase Latin letter with accents as plain ASCII, where it is one.
fn fold(c: char) -> Option<&'static str> {
    Some(match c {
        'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' | 'ā' | 'ă' | 'ą' => "a",
        'ç' | 'ć' | 'ĉ' | 'ċ' | 'č' => "c",
        'ď' | 'đ' | 'ð' => "d",
        'è' | 'é' | 'ê' | 'ë' | 'ē' | 'ĕ' | 'ė' | 'ę' | 'ě' => "e",
        'ĝ' | 'ğ' | 'ġ' | 'ģ' => "g",
        'ĥ' | 'ħ' => "h",
        'ì' | 'í' | 'î' | 'ï' | 'ĩ' | 'ī' | 'ĭ' | 'į' | 'ı' => "i",
        'ĵ' => "j",
        'ķ' => "k",
        'ĺ' | 'ļ' | 'ľ' | 'ŀ' | 'ł' => "l",
        'ñ' | 'ń' | 'ņ' | 'ň' => "n",
        'ò' | 'ó' | 'ô' | 'õ' | 'ö' | 'ø' | 'ō' | 'ŏ' | 'ő' => "o",
        'ŕ' | 'ŗ' | 'ř' => "r",
        'ś' | 'ŝ' | 'ş' | 'š' | 'ș' => "s",
        'ţ' | 'ť' | 'ŧ' | 'ț' => "t",
        'ù' | 'ú' | 'û' | 'ü' | 'ũ' | 'ū' | 'ŭ' | 'ů' | 'ű' | 'ų' => "u",
        'ŵ' => "w",
        'ý' | 'ÿ' | 'ŷ' => "y",
        'ź' | 'ż' | 'ž' => "z",
        'ß' => "ss",
        'æ' => "ae",
        'œ' => "oe",
        'þ' => "th",
        _ => return None,
    })
}

/// What a stream or a snapshot asked for; each left out is the camera's own default.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Asked {
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub fps: Option<f64>,
}

impl Asked {
    pub fn nothing(&self) -> bool {
        self.width.is_none() && self.height.is_none() && self.fps.is_none()
    }
}

/// The frame rate a stream gets when it asks none and the default is of another size: smooth, and no more.
const FPS_PLAIN: f64 = 30.0;
const FPS_SLACK: f64 = 0.01;

/// The native format for `asked`: the smallest size at or above it (the largest when none is), so a frame is never
/// upscaled; at that size the slowest rate at or above the one asked (the fastest when none is), and the camera's own
/// JPEG over raw frames remoted would encode. Nothing asked is the camera's default format.
pub fn choose(formats: &Formats, asked: &Asked) -> Option<Format> {
    let list = &formats.list;
    if list.is_empty() {
        return None;
    }
    let size = |f: &Format| (f.width, f.height);
    let default = formats
        .default
        .filter(|d| list.iter().any(|f| f.same_picture(d)));
    let (width, height) = if asked.width.is_none() && asked.height.is_none() {
        match default {
            Some(d) => size(&d),
            None => list.iter().max_by_key(|f| (f.area(), f.width)).map(size)?,
        }
    } else {
        let fits = |f: &&Format| {
            asked.width.is_none_or(|w| f.width >= w) && asked.height.is_none_or(|h| f.height >= h)
        };
        match list.iter().filter(fits).min_by_key(|f| (f.area(), f.width)) {
            Some(f) => size(f),
            None => list.iter().max_by_key(|f| (f.area(), f.width)).map(size)?,
        }
    };
    let at_size: Vec<&Format> = list.iter().filter(|f| size(f) == (width, height)).collect();
    let rates = at_size.iter().map(|f| f.fps);
    let fastest = rates.clone().fold(f64::MIN, f64::max);
    let fps = match asked.fps {
        Some(want) => rates
            .clone()
            .filter(|&r| r + FPS_SLACK >= want)
            .fold(None, |best: Option<f64>, r| {
                Some(best.map_or(r, |b| b.min(r)))
            })
            .unwrap_or(fastest),
        None => match default.filter(|d| size(d) == (width, height)) {
            Some(d) => d.fps,
            None => rates
                .clone()
                .filter(|&r| r <= FPS_PLAIN + FPS_SLACK)
                .fold(None, |best: Option<f64>, r| {
                    Some(best.map_or(r, |b| b.max(r)))
                })
                .unwrap_or_else(|| rates.fold(f64::MAX, f64::min)),
        },
    };
    let at_rate = |f: &&&Format| (f.fps - fps).abs() < FPS_SLACK;
    at_size
        .iter()
        .filter(at_rate)
        .find(|f| f.encoding == Encoding::Mjpeg)
        .or_else(|| at_size.iter().find(at_rate))
        .map(|f| **f)
}

/// A control the camera cannot take, and why: the route's 400 `{error, control}`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Rejected {
    pub control: String,
    pub error: String,
}

impl Rejected {
    pub fn new(control: &str, error: String) -> Rejected {
        Rejected {
            control: control.to_owned(),
            error,
        }
    }
}

/// Whether every setting can be taken as the controls stand, before any is applied: one that cannot refuses them all.
pub fn check(controls: &[Control], set: &[(String, Setting)]) -> Result<(), Rejected> {
    for (id, setting) in set {
        let Some(control) = controls.iter().find(|c| &c.id == id) else {
            return Err(Rejected::new(
                id,
                format!("this camera has no control {id:?}"),
            ));
        };
        let label = &control.label;
        match *setting {
            Setting::Auto if !control.auto_capable => {
                return Err(Rejected::new(
                    id,
                    format!("{label} cannot be left to the camera: set a value"),
                ));
            }
            Setting::Auto => {}
            Setting::Value(value) => match control.kind {
                ControlType::Boolean if value != 0 && value != 1 => {
                    return Err(Rejected::new(id, format!("{label} is 0 or 1, not {value}")));
                }
                ControlType::Menu => {
                    let options = control.options.as_deref().unwrap_or_default();
                    if !options.iter().any(|option| option.value == value) {
                        let values: Vec<String> = options
                            .iter()
                            .map(|o| format!("{} ({})", o.value, o.label))
                            .collect();
                        return Err(Rejected::new(
                            id,
                            format!("{label} is one of {}, not {value}", values.join(", ")),
                        ));
                    }
                }
                ControlType::Range | ControlType::Boolean => {
                    let step = control.step.max(1);
                    if value < control.min
                        || value > control.max
                        || (value - control.min) % step != 0
                    {
                        return Err(Rejected::new(
                            id,
                            format!(
                                "{label} is {} to {} in steps of {step}, not {value}",
                                control.min, control.max
                            ),
                        ));
                    }
                }
            },
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::camera::platform::MenuOption;

    fn mjpeg(width: u32, height: u32, fps: f64) -> Format {
        Format::new(width, height, fps, Encoding::Mjpeg)
    }

    fn raw(width: u32, height: u32, fps: f64) -> Format {
        Format::new(width, height, fps, Encoding::Raw)
    }

    // A UVC webcam's usual set: MJPEG at every size at 30, raw (YUY2) slow at the large sizes.
    fn webcam() -> Formats {
        Formats {
            list: vec![
                raw(640, 480, 30.0),
                mjpeg(640, 480, 30.0),
                raw(1280, 720, 10.0),
                mjpeg(1280, 720, 30.0),
                mjpeg(1280, 720, 15.0),
                raw(1920, 1080, 5.0),
                mjpeg(1920, 1080, 30.0),
                raw(320, 240, 30.0),
            ],
            default: Some(raw(640, 480, 30.0)),
        }
    }

    fn asked(width: Option<u32>, height: Option<u32>, fps: Option<f64>) -> Asked {
        Asked { width, height, fps }
    }

    #[test]
    fn nothing_asked_is_the_default_size_and_rate_in_the_cameras_own_jpeg() {
        assert_eq!(
            choose(&webcam(), &Asked::default()),
            Some(mjpeg(640, 480, 30.0))
        );
        // No default said: the largest.
        let formats = Formats {
            default: None,
            ..webcam()
        };
        assert_eq!(
            choose(&formats, &Asked::default()),
            Some(mjpeg(1920, 1080, 30.0))
        );
    }

    #[test]
    fn a_size_asked_gets_the_smallest_at_or_above_it_and_never_an_upscale() {
        assert_eq!(
            choose(&webcam(), &asked(Some(1000), None, None)),
            Some(mjpeg(1280, 720, 30.0))
        );
        assert_eq!(
            choose(&webcam(), &asked(Some(1280), Some(720), None)),
            Some(mjpeg(1280, 720, 30.0))
        );
        assert_eq!(
            choose(&webcam(), &asked(None, Some(481), None)),
            Some(mjpeg(1280, 720, 30.0))
        );
        assert_eq!(
            choose(&webcam(), &asked(Some(100), None, None)),
            Some(raw(320, 240, 30.0))
        );
        // Larger than any: the largest there is.
        assert_eq!(
            choose(&webcam(), &asked(Some(3840), Some(2160), None)),
            Some(mjpeg(1920, 1080, 30.0))
        );
    }

    #[test]
    fn a_rate_asked_gets_the_slowest_at_or_above_it_and_raw_only_where_no_jpeg_has_it() {
        assert_eq!(
            choose(&webcam(), &asked(Some(1280), None, Some(12.0))),
            Some(mjpeg(1280, 720, 15.0))
        );
        assert_eq!(
            choose(&webcam(), &asked(Some(1280), None, Some(60.0))),
            Some(mjpeg(1280, 720, 30.0))
        );
        assert_eq!(
            choose(&webcam(), &asked(Some(1280), None, Some(5.0))),
            Some(raw(1280, 720, 10.0))
        );
        // 29.97 is 30 to a camera that says 30000/1001.
        let ntsc = Formats {
            list: vec![mjpeg(640, 480, 29.97), mjpeg(640, 480, 15.0)],
            default: None,
        };
        assert_eq!(
            choose(&ntsc, &asked(None, None, Some(29.97))),
            Some(mjpeg(640, 480, 29.97))
        );
        assert_eq!(
            choose(&ntsc, &Asked::default()),
            Some(mjpeg(640, 480, 29.97))
        );
    }

    #[test]
    fn a_size_other_than_the_defaults_runs_at_30_or_its_slowest_above() {
        let fast = Formats {
            list: vec![
                mjpeg(1280, 720, 60.0),
                mjpeg(1280, 720, 120.0),
                mjpeg(640, 480, 30.0),
            ],
            default: Some(mjpeg(640, 480, 30.0)),
        };
        assert_eq!(
            choose(&fast, &asked(Some(1280), None, None)),
            Some(mjpeg(1280, 720, 60.0))
        );
        assert_eq!(choose(&Formats::default(), &Asked::default()), None);
    }

    #[test]
    fn an_id_is_the_name_slugged_and_six_hex_digits_of_the_os_path() {
        let id = camera_id(
            "ASUS FHD webcam",
            r"\\?\usb#vid_13d3&pid_56eb&mi_00#6&2b9c7f6e&0&0000#{e5323777-f976-4f5b-9b55-b94699c46e44}\global",
        );
        let (slug, hash) = id.rsplit_once('-').unwrap();
        assert_eq!(slug, "asus-fhd-webcam");
        assert_eq!(hash.len(), 6);
        assert!(
            hash.bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        );
        // The same camera in another case, the same id; another port, another.
        assert_eq!(
            id,
            camera_id(
                "ASUS FHD webcam",
                r"\\?\USB#VID_13D3&PID_56EB&MI_00#6&2B9C7F6E&0&0000#{E5323777-F976-4F5B-9B55-B94699C46E44}\GLOBAL"
            )
        );
        assert_ne!(id, camera_id("ASUS FHD webcam", r"\\?\usb#other"));
        assert_eq!(
            &camera_id(
                "HD Pro Webcam C920",
                "/dev/v4l/by-path/pci-0000:00:14.0-usb-0:2:1.0-video-index0"
            )[..19],
            "hd-pro-webcam-c920-"
        );
        assert!(camera_id("Ünïcødé ☺", "x").starts_with("unicode-"));
        // rog's phone, through Windows' virtual camera.
        assert!(
            camera_id(
                "Urządzenie S10 użytkownika Artur (Windows Virtual Camera)",
                "x"
            )
            .starts_with("urzadzenie-s10-uzytkownika-artur-windows-")
        );
        assert!(camera_id("☺", "x").starts_with("camera-"));
        let long = camera_id(&"very long camera name ".repeat(5), "x");
        let pattern = |id: &str| {
            let (slug, hash) = id.rsplit_once('-').unwrap();
            !slug.is_empty()
                && slug.len() <= 41
                && slug.as_bytes()[0].is_ascii_alphanumeric()
                && slug
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
                && hash.len() == 6
        };
        assert!(pattern(&long), "{long}");
        assert!(!long.contains("--"));
    }

    fn control(
        id: &str,
        kind: ControlType,
        min: i64,
        max: i64,
        step: i64,
        auto_capable: bool,
    ) -> Control {
        Control {
            id: id.into(),
            label: id.into(),
            kind,
            min,
            max,
            step,
            default: min,
            value: min,
            auto_capable,
            auto: false,
            options: (kind == ControlType::Menu).then(|| {
                vec![
                    MenuOption {
                        value: 0,
                        label: "Disabled".into(),
                    },
                    MenuOption {
                        value: 1,
                        label: "50 Hz".into(),
                    },
                    MenuOption {
                        value: 2,
                        label: "60 Hz".into(),
                    },
                ]
            }),
            unit: None,
        }
    }

    #[test]
    fn a_control_set_is_taken_whole_or_refused_by_the_control_it_cannot_take() {
        let controls = [
            control("zoom", ControlType::Range, 100, 500, 10, false),
            control("focus", ControlType::Range, 0, 250, 5, true),
            control(
                "backlight-compensation",
                ControlType::Boolean,
                0,
                1,
                1,
                false,
            ),
            control("power-line-frequency", ControlType::Menu, 0, 2, 1, false),
        ];
        let set = |pairs: &[(&str, Setting)]| -> Vec<(String, Setting)> {
            pairs.iter().map(|(id, s)| ((*id).to_owned(), *s)).collect()
        };
        assert_eq!(
            check(
                &controls,
                &set(&[
                    ("zoom", Setting::Value(200)),
                    ("focus", Setting::Auto),
                    ("backlight-compensation", Setting::Value(1)),
                    ("power-line-frequency", Setting::Value(1)),
                ])
            ),
            Ok(())
        );
        let refused =
            |pairs: &[(&str, Setting)]| check(&controls, &set(pairs)).unwrap_err().control;
        assert_eq!(
            refused(&[("zoom", Setting::Value(200)), ("pan", Setting::Value(0))]),
            "pan"
        );
        assert_eq!(refused(&[("zoom", Setting::Value(505))]), "zoom");
        assert_eq!(
            refused(&[("zoom", Setting::Value(205))]),
            "zoom",
            "off its step"
        );
        assert_eq!(refused(&[("zoom", Setting::Auto)]), "zoom", "no auto mode");
        assert_eq!(
            refused(&[("backlight-compensation", Setting::Value(2))]),
            "backlight-compensation"
        );
        assert_eq!(
            refused(&[("power-line-frequency", Setting::Value(3))]),
            "power-line-frequency"
        );
        let words = check(&controls, &set(&[("zoom", Setting::Value(99))]))
            .unwrap_err()
            .error;
        assert_eq!(words, "zoom is 100 to 500 in steps of 10, not 99");
    }
}
