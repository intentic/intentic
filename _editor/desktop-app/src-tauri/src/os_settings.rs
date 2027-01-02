//! THIS COMPUTER'S OWN SETTINGS, ON INTENTIC OS (2026-10-16): the network, the sound, the screens, the keyboard, the
//! pointer, the power (power.rs) and the time zone, as the system settings show and change them (src/systemSettings/;
//! Bluetooth, the brightness, the printers and scanners and what uses the computer in files of their own beside this too), and the drives a person
//! plugs in, on This device (src/device/intenticOs/drives/). Each is
//! a verb of the OS's own `ic os`, read as the JSON the contract pins
//! (_shared/sandbox-contract/src/schemas/intentic-os.ts, "THE MACHINE'S OWN SETTINGS"). This app never speaks to
//! WirePlumber, sway or the system itself, so a person here and the agent in the machine's own sandbox change
//! the same things the same way. Like os.rs, it runs the OS's own `ic` (`/usr/bin/ic`), never the one beside this app.
//!
//! A thread of its own watches the drives ([`start`]): every few seconds it asks ic which are plugged in, tells every
//! window ([`DRIVES_EVENT`]), and puts up a notification for one that was not there before, in the reader's language
//! ([`os_drive_words`]), which opens This device when pressed. A copy off a drive into a sandbox streams its progress to
//! every window ([`IMPORT_EVENT`]), one copy at a time.

pub mod power;

use std::collections::BTreeSet;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use intentic_ic_client::{Line, Ran};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

pub mod bluetooth;
pub mod brightness;
pub mod games;
pub mod language;
mod looking;
pub mod past;
pub mod pc;
pub mod printers;
pub mod scanners;
pub mod ssh;
mod talk;
pub mod usage;

use crate::os::{self, Image};
use crate::scripts::{self, Heard, Stream};
use crate::setup_link::{NoticeArgs, NoticeKind};

/* THE EXITS `ic os` ANSWERS WITH, as the contract names them. */

/// Not Intentic OS (`IC_OS_NOT_INTENTIC_OS_EXIT`): nothing here has a card.
const EXIT_NOT_OS: i32 = 3;
/// The screen verbs on an edition with no screen, the server edition (`IC_OS_NO_SCREEN_EXIT`).
const EXIT_NO_SCREEN: i32 = 4;
/// The network wants a password it was not given, or refused the one it was (`IC_OS_WIFI_PASSWORD_EXIT`).
const EXIT_WIFI_PASSWORD: i32 = 5;
/// What is on the drive would not fit in the sandbox, and nothing was copied (`IC_OS_DRIVE_NO_ROOM_EXIT`).
const EXIT_NO_ROOM: i32 = 6;

/* HOW LONG EACH MAY TAKE: every call is bounded, and a hung one is killed with all it started. */

/// A status or a list: the system, WirePlumber and sway each answer in well under a second.
const READ_LIMIT: Duration = Duration::from_secs(20);
/// The Wi-Fi list rescans first, which takes the adapter a few seconds, more on a busy band.
const WIFI_LIST_LIMIT: Duration = Duration::from_secs(30);
/// Joining a network: associating, the password checked, an address handed out.
const WIFI_JOIN_LIMIT: Duration = Duration::from_secs(90);
/// A setting changed: the radio, a volume, a screen's mode, a layout, a network forgotten.
const CHANGE_LIMIT: Duration = Duration::from_secs(30);
/// Ejecting writes out whatever is still on its way to the drive first.
const EJECT_LIMIT: Duration = Duration::from_secs(120);
/// A copy off a whole disk of photos over USB 2 runs for hours.
const IMPORT_LIMIT: Duration = Duration::from_secs(12 * 60 * 60);
/// One folder of a drive: quick once it is open, but the first look opens it, which may take a minute on a
/// big or untidy filesystem (ic gives it 90 seconds).
const FILES_LIMIT: Duration = Duration::from_secs(100);

/// What the commands answer on a computer that is not Intentic OS.
const NOT_OS: &str = "This computer doesn't run Intentic OS.";
/// What a screen change answers on an edition with no screen.
const NO_SCREEN: &str = "This computer has no screen to set up.";

/* WHAT `ic os` IS ASKED: the contract's argv builders (intentic-os.ts `icOs…Args`), spelled the same here, each checked
 * the way the contract's schemas check it, so nothing reaches ic's command line as a flag or a path out of where it
 * belongs. */

const NETWORK_STATUS_ARGS: [&str; 4] = ["os", "network", "status", "--json"];
const WIFI_LIST_ARGS: [&str; 5] = ["os", "network", "wifi", "list", "--json"];
const SOUND_STATUS_ARGS: [&str; 4] = ["os", "sound", "status", "--json"];
const SOUND_OUTPUTS_ARGS: [&str; 4] = ["os", "sound", "outputs", "--json"];
const DISPLAY_LIST_ARGS: [&str; 4] = ["os", "display", "list", "--json"];
const KEYBOARD_STATUS_ARGS: [&str; 4] = ["os", "keyboard", "status", "--json"];
const KEYBOARD_LAYOUTS_ARGS: [&str; 4] = ["os", "keyboard", "layouts", "--json"];
const SOUND_INPUTS_ARGS: [&str; 4] = ["os", "sound", "inputs", "--json"];
const SOUND_EFFECTS_ARGS: [&str; 4] = ["os", "sound", "effects", "--json"];
const POINTER_STATUS_ARGS: [&str; 4] = ["os", "pointer", "status", "--json"];
const CLOCK_STATUS_ARGS: [&str; 4] = ["os", "clock", "status", "--json"];
const TIME_ZONES_ARGS: [&str; 4] = ["os", "clock", "zones", "--json"];
const DRIVES_LIST_ARGS: [&str; 4] = ["os", "drives", "list", "--json"];

fn owned(parts: &[&str]) -> Vec<String> {
    parts.iter().map(|part| (*part).to_string()).collect()
}

/// The contract's names: a letter or digit first, then at most `rest` letters, digits or `extra`. Pure.
fn is_name(text: &str, extra: &str, rest: usize) -> bool {
    let mut chars = text.chars();
    chars
        .next()
        .is_some_and(|first| first.is_ascii_alphanumeric())
        && text.len() <= rest + 1
        && chars.all(|character| character.is_ascii_alphanumeric() || extra.contains(character))
}

/// A screen's connector (`HDMI-A-1`, `eDP-1`).
pub fn is_output_name(text: &str) -> bool {
    is_name(text, "_.-", 63)
}

/// An xkb layout or variant (`de`, `nodeadkeys`).
pub fn is_xkb_name(text: &str) -> bool {
    is_name(text, "_+-", 63)
}

/// A tz database name (`Europe/Warsaw`, `America/Argentina/Buenos_Aires`, `UTC`): up to three names, the first beginning
/// with a letter.
pub fn is_time_zone(text: &str) -> bool {
    let parts: Vec<&str> = text.split('/').collect();
    parts.len() <= 3
        && text.starts_with(|first: char| first.is_ascii_alphabetic())
        && parts.iter().all(|part| is_name(part, "_+-", 31))
}

/// A drive's device (`/dev/sdb1`).
pub fn is_block_device(text: &str) -> bool {
    text.strip_prefix("/dev/")
        .is_some_and(|name| is_name(name, "._-", 63))
}

/// A sandbox's slug.
pub fn is_sandbox_slug(text: &str) -> bool {
    is_name(text, "_.-", 127) && !text.contains("..")
}

/// A Wi-Fi network's name: whatever it broadcasts, at most 32 bytes. It goes after `--`, so a hyphen is no flag; a NUL
/// cannot ride on a command line at all.
pub fn is_ssid(text: &str) -> bool {
    (1..=32).contains(&text.len()) && !text.contains('\0')
}

/// A folder inside the sandbox's /work: relative, no `..`, no leading slash or hyphen, at most 255 characters as the
/// contract counts them (UTF-16).
pub fn is_import_path(text: &str) -> bool {
    (1..=255).contains(&text.encode_utf16().count())
        && !text.starts_with('/')
        && !text.starts_with('-')
        && !text.contains('\0')
        && text.split('/').all(|part| !matches!(part, "" | "." | ".."))
}

/// A folder or file on a drive, from its top: relative, no `.` or `..` part, nothing that reads as a flag, at most 1024
/// characters as the contract counts them (UTF-16). Any other character a person named it with is fine.
pub fn is_drive_path(text: &str) -> bool {
    (1..=1024).contains(&text.encode_utf16().count())
        && !text.starts_with('/')
        && !text.starts_with('-')
        && !text.contains('\0')
        && text.split('/').all(|part| !matches!(part, "" | "." | ".."))
}

/// How much bigger a screen draws everything: 0.5 to 4 times. NaN is no scale.
fn is_scale(scale: f64) -> bool {
    (0.5..=4.0).contains(&scale)
}

/// A screen's mode as `--mode` takes it, `1920x1080@60`: the rate to three decimals at most, written the way the
/// contract's `displayModeArg` writes it (`Number(refresh.toFixed(3))`). Pure.
pub fn mode_arg(mode: &Mode) -> String {
    let refresh = (mode.refresh * 1000.0).round() / 1000.0;
    format!("{}x{}@{refresh}", mode.width, mode.height)
}

pub fn wifi_connect_args(ssid: &str, with_password: bool) -> Result<Vec<String>, String> {
    if !is_ssid(ssid) {
        return Err(format!("{ssid:?} is not a Wi-Fi network's name"));
    }
    let mut args = owned(&["os", "network", "wifi", "connect"]);
    if with_password {
        args.push("--password-stdin".into());
    }
    args.extend(["--".into(), ssid.to_string()]);
    Ok(args)
}

pub fn wifi_forget_args(ssid: &str) -> Result<Vec<String>, String> {
    if !is_ssid(ssid) {
        return Err(format!("{ssid:?} is not a Wi-Fi network's name"));
    }
    Ok(owned(&["os", "network", "wifi", "forget", "--", ssid]))
}

pub fn wifi_radio_args(on: bool) -> Vec<String> {
    owned(&["os", "network", "wifi", if on { "on" } else { "off" }])
}

/// At least one of the two: a volume 0-100 (rounded, as the contract rounds it), and muted or not.
pub fn sound_set_args(volume: Option<f64>, muted: Option<bool>) -> Result<Vec<String>, String> {
    level_args("set", volume, muted)
}

/// The same for the microphone in use.
pub fn sound_set_input_args(
    volume: Option<f64>,
    muted: Option<bool>,
) -> Result<Vec<String>, String> {
    level_args("set-input", volume, muted)
}

fn level_args(verb: &str, volume: Option<f64>, muted: Option<bool>) -> Result<Vec<String>, String> {
    let mut args = owned(&["os", "sound", verb]);
    if let Some(volume) = volume {
        let rounded = volume.round();
        if !(0.0..=100.0).contains(&rounded) {
            return Err(format!("{volume} is not a volume from 0 to 100"));
        }
        // Whole, as the contract's `String(Math.round(volume))` writes it: never `-0` for a hair under nothing.
        args.extend(["--volume".into(), (rounded as u8).to_string()]);
    }
    if let Some(muted) = muted {
        args.push(if muted { "--mute" } else { "--unmute" }.into());
    }
    if args.len() == 3 {
        return Err("a sound change names a volume, muted, or both".into());
    }
    args.push("--json".into());
    Ok(args)
}

pub fn sound_output_args(id: u32) -> Vec<String> {
    owned(&["os", "sound", "output", &id.to_string()])
}

pub fn sound_input_args(id: u32) -> Vec<String> {
    owned(&["os", "sound", "input", &id.to_string()])
}

/// At least one of the three, each on or off.
pub fn sound_set_effects_args(
    fuller: Option<bool>,
    even: Option<bool>,
    surround: Option<bool>,
) -> Result<Vec<String>, String> {
    let mut args = owned(&["os", "sound", "set-effects"]);
    for (flag, on) in [
        ("--fuller", fuller),
        ("--even", even),
        ("--surround", surround),
    ] {
        if let Some(on) = on {
            args.extend([flag.into(), if on { "on" } else { "off" }.into()]);
        }
    }
    if args.len() == 3 {
        return Err("a change of the sound's effects names one of them".into());
    }
    args.push("--json".into());
    Ok(args)
}

/// At least one of the two: a mode the screen offers, and how much bigger everything is drawn. `tried`, until the next
/// start only.
pub fn display_set_args(
    output: &str,
    mode: Option<&Mode>,
    scale: Option<f64>,
    tried: bool,
) -> Result<Vec<String>, String> {
    if !is_output_name(output) {
        return Err(format!("{output:?} is not a screen's name"));
    }
    let mut args = owned(&["os", "display", "set", output]);
    if let Some(mode) = mode {
        if !mode.valid() {
            return Err("a screen's mode has pixels across and down, and a rate".into());
        }
        args.extend(["--mode".into(), mode_arg(mode)]);
    }
    if let Some(scale) = scale {
        if !is_scale(scale) {
            return Err(format!("{scale} is not a size from 0.5 to 4 times"));
        }
        args.extend(["--scale".into(), format!("{scale}")]);
    }
    if args.len() == 4 {
        return Err("a display change names a mode, a scale, or both".into());
    }
    if tried {
        args.push("--try".into());
    }
    Ok(args)
}

/// Farther than any row of screens reaches, and as far as the contract's `IntenticOsDisplaySpotSchema` lets one go.
const FARTHEST: u32 = 100_000;

pub fn display_arrange_args(spots: &[Spot]) -> Result<Vec<String>, String> {
    if spots.is_empty() {
        return Err("an arrangement names a screen and where it stands".into());
    }
    let mut args = owned(&["os", "display", "arrange"]);
    for Spot { output, x, y } in spots {
        if !is_output_name(output) {
            return Err(format!("{output:?} is not a screen's name"));
        }
        if x.unsigned_abs() > FARTHEST || y.unsigned_abs() > FARTHEST {
            return Err(format!("{x}, {y} is no place for a screen"));
        }
        args.push(format!("{output}:{x},{y}"));
    }
    Ok(args)
}

/// Somebody sees a picture on it.
pub fn display_seen_args(output: &str) -> Result<Vec<String>, String> {
    if !is_output_name(output) {
        return Err(format!("{output:?} is not a screen's name"));
    }
    Ok(owned(&["os", "display", "seen", output]))
}

pub fn keyboard_set_args(layout: &str, variant: Option<&str>) -> Result<Vec<String>, String> {
    if !is_xkb_name(layout) {
        return Err(format!("{layout:?} is not a keyboard layout"));
    }
    let mut args = owned(&["os", "keyboard", "set", layout]);
    if let Some(variant) = variant {
        if !is_xkb_name(variant) {
            return Err(format!("{variant:?} is not a keyboard layout's variant"));
        }
        args.extend(["--variant".into(), variant.to_string()]);
    }
    Ok(args)
}

/// The two pointing devices `ic os pointer set` names.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PointerDevice {
    Touchpad,
    Mouse,
}

/// At least one of the four: a tap that clicks (a touchpad's alone), the page following the fingers, the speed, -100 to
/// 100, as one word so a slower one is no flag, and the acceleration (a mouse's alone).
pub fn pointer_set_args(
    device: PointerDevice,
    tap: Option<bool>,
    natural_scroll: Option<bool>,
    speed: Option<f64>,
    acceleration: Option<bool>,
) -> Result<Vec<String>, String> {
    let on_off = |on: bool| if on { "on" } else { "off" }.to_string();
    let mut args = owned(&[
        "os",
        "pointer",
        "set",
        match device {
            PointerDevice::Touchpad => "touchpad",
            PointerDevice::Mouse => "mouse",
        },
    ]);
    if let Some(tap) = tap {
        if device == PointerDevice::Mouse {
            return Err("only a touchpad takes a tap for a click".into());
        }
        args.extend(["--tap".into(), on_off(tap)]);
    }
    if let Some(natural) = natural_scroll {
        args.extend(["--natural-scroll".into(), on_off(natural)]);
    }
    if let Some(speed) = speed {
        let rounded = speed.round();
        if !(-100.0..=100.0).contains(&rounded) {
            return Err(format!("{speed} is not a speed from -100 to 100"));
        }
        args.push(format!("--speed={}", rounded as i8));
    }
    if let Some(accelerated) = acceleration {
        if device == PointerDevice::Touchpad {
            return Err("only a mouse's acceleration can be switched".into());
        }
        args.extend(["--acceleration".into(), on_off(accelerated)]);
    }
    if args.len() == 4 {
        return Err("a pointer change names a tap, a scroll direction, a speed, an acceleration, or several".into());
    }
    args.push("--json".into());
    Ok(args)
}

pub fn time_zone_set_args(zone: &str) -> Result<Vec<String>, String> {
    if !is_time_zone(zone) {
        return Err(format!("{zone:?} is not a time zone"));
    }
    Ok(owned(&["os", "clock", "set-timezone", zone]))
}

pub fn drive_import_args(
    device: &str,
    sandbox: &str,
    path: Option<&str>,
    from: Option<&str>,
) -> Result<Vec<String>, String> {
    if !is_block_device(device) {
        return Err(format!("{device:?} is not a drive"));
    }
    if !is_sandbox_slug(sandbox) {
        return Err(format!("{sandbox:?} is not a sandbox"));
    }
    let mut args = owned(&["os", "drives", "import", device, "--to", sandbox]);
    if let Some(path) = path {
        if !is_import_path(path) {
            return Err(format!("{path:?} is not a folder inside the sandbox"));
        }
        args.extend(["--path".into(), path.to_string()]);
    }
    if let Some(from) = from {
        if !is_drive_path(from) {
            return Err(format!("{from:?} is not a folder or file on the drive"));
        }
        args.extend(["--from".into(), from.to_string()]);
    }
    args.push("--json".into());
    Ok(args)
}

pub fn drive_files_args(device: &str, path: Option<&str>) -> Result<Vec<String>, String> {
    if !is_block_device(device) {
        return Err(format!("{device:?} is not a drive"));
    }
    let mut args = owned(&["os", "drives", "files", device]);
    if let Some(path) = path {
        if !is_drive_path(path) {
            return Err(format!("{path:?} is not a folder on the drive"));
        }
        args.extend(["--path".into(), path.to_string()]);
    }
    args.push("--json".into());
    Ok(args)
}

pub fn drive_eject_args(device: &str) -> Result<Vec<String>, String> {
    if !is_block_device(device) {
        return Err(format!("{device:?} is not a drive"));
    }
    Ok(owned(&["os", "drives", "eject", device]))
}

/// A Wi-Fi password goes on ic's stdin as one line, never on its command line (`ps` shows that to anyone here).
fn check_password(password: &str) -> Result<(), String> {
    if password.len() > 256 || password.contains(['\n', '\r', '\0']) {
        return Err("A Wi-Fi password is one line.".into());
    }
    Ok(())
}

/* WHAT `ic os` SAID: the contract's shapes, read strictly, so what reaches a card is what its types say. A key a newer ic
 * adds is dropped, as the contract's schemas drop it. */

/// An answer of ic's, checked past what its type says: a percentage is at most 100, a mode has pixels.
pub(crate) trait Answer: DeserializeOwned {
    fn valid(&self) -> bool {
        true
    }
}

/// One part of a line of `ic os watch --json` (shell/status.rs), read as strictly as the verb's own answer: None for a
/// part that is null or not what its type says. Pure.
pub(crate) fn watched<T: Answer>(part: &serde_json::Value) -> Option<T> {
    serde_json::from_value::<T>(part.clone())
        .ok()
        .filter(T::valid)
}

/// The answer in what ic printed: its one object, read and checked. Pure.
fn answer<T: Answer>(stdout: &str) -> Option<T> {
    scripts::json_object_in(stdout)
        .and_then(|object| serde_json::from_value::<T>(object).ok())
        .filter(T::valid)
}

fn percent(value: u8) -> bool {
    value <= 100
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NetworkKind {
    Wifi,
    Ethernet,
    #[serde(rename = "none")]
    Offline,
}

/// `ic os network status --json`: how this machine is online right now.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkStatus {
    pub connected: bool,
    pub kind: NetworkKind,
    pub name: Option<String>,
    pub signal: Option<u8>,
}

impl Answer for NetworkStatus {
    fn valid(&self) -> bool {
        self.signal.is_none_or(percent)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WifiNetwork {
    pub ssid: String,
    pub signal: u8,
    pub secured: bool,
    pub known: bool,
    pub active: bool,
}

/// `ic os network wifi list --json`: the networks in reach, strongest first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WifiList {
    pub adapter: bool,
    pub enabled: bool,
    pub networks: Vec<WifiNetwork>,
}

impl Answer for WifiList {
    fn valid(&self) -> bool {
        self.networks.iter().all(|network| percent(network.signal))
    }
}

/// `ic os sound status --json`, and what `ic os sound set --json` says after a change.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SoundStatus {
    pub volume: u8,
    pub muted: bool,
    pub output: Option<String>,
}

impl Answer for SoundStatus {
    fn valid(&self) -> bool {
        percent(self.volume)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SoundOutput {
    pub id: u32,
    pub name: String,
    pub default: bool,
}

/// `ic os sound outputs --json`: every speaker, headphone and screen that plays sound.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SoundOutputs {
    pub outputs: Vec<SoundOutput>,
}

impl Answer for SoundOutputs {}

/// `ic os sound inputs --json`, and what `ic os sound set-input --json` says after a change: every microphone, and how loud
/// the one in use is taken.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SoundInputs {
    pub volume: u8,
    pub muted: bool,
    pub inputs: Vec<SoundOutput>,
}

impl Answer for SoundInputs {
    fn valid(&self) -> bool {
        percent(self.volume)
    }
}

/// `ic os sound effects --json`, and what `ic os sound set-effects --json` says after a change: what is done to the sound
/// on its way out, all of it off until somebody turns it on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SoundEffects {
    pub fuller: bool,
    pub even: bool,
    pub surround: bool,
}

impl Answer for SoundEffects {}

/// `ic os power status --json`: whether this machine has a battery, how full it is and whether it charges.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PowerStatus {
    pub battery: bool,
    pub percent: Option<u8>,
    pub charging: Option<bool>,
}

impl Answer for PowerStatus {
    fn valid(&self) -> bool {
        self.percent.is_none_or(percent)
    }
}

/// A screen's mode: pixels across and down, and how many times a second it redraws.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Mode {
    pub width: u32,
    pub height: u32,
    pub refresh: f64,
}

impl Mode {
    fn valid(&self) -> bool {
        self.width > 0 && self.height > 0 && self.refresh.is_finite() && self.refresh >= 0.0
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Display {
    pub name: String,
    pub make: Option<String>,
    pub model: Option<String>,
    pub enabled: bool,
    pub current: Option<Mode>,
    pub modes: Vec<Mode>,
    pub scale: Option<f64>,
    /// The mode it was set to, where no picture got through to it in that and it shows a slower one (ic's os/display/link.blood).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lowered_from: Option<Mode>,
    /// It shows the mode it was set to with the colours of four pixels sent as one, for the same reason. There only then.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub half_colours: Option<bool>,
    /// It is in use, and nobody has said they see a picture on it (ic's os/display/seen.blood). There only then.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unseen: Option<bool>,
    /// The screen itself may still say that it gets its picture, and then nobody is asked. There only beside `unseen`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asked: Option<bool>,
    /// The mode to try when they do not, where there is one below this.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub safer: Option<Mode>,
    /// Where it stands beside the others while it is in use, from an ic that says it (2027-01).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub place: Option<Place>,
}

/// A screen's place among the others, in points: its pixels divided by its scale.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Place {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// Where a screen is to stand: its top left corner.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Spot {
    pub output: String,
    pub x: i32,
    pub y: i32,
}

/// `ic os display list --json`: every screen, by the connector the other verbs name it by.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayList {
    pub outputs: Vec<Display>,
}

impl Answer for DisplayList {
    fn valid(&self) -> bool {
        self.outputs.iter().all(|output| {
            let shown = output
                .current
                .iter()
                .chain(&output.lowered_from)
                .chain(&output.safer);
            output.modes.iter().chain(shown).all(Mode::valid)
                && output.scale.is_none_or(|scale| scale > 0.0)
                && output
                    .place
                    .as_ref()
                    .is_none_or(|place| place.width > 0 && place.height > 0)
        })
    }
}

/// `ic os keyboard status --json`: the layout in use, its variant, and its name for a person.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyboardStatus {
    pub layout: String,
    pub variant: Option<String>,
    pub name: Option<String>,
}

impl Answer for KeyboardStatus {}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyboardVariant {
    pub variant: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyboardLayout {
    pub layout: String,
    pub name: String,
    pub variants: Vec<KeyboardVariant>,
}

/// `ic os keyboard layouts --json`: every layout xkb knows, each with its variants.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyboardLayouts {
    pub layouts: Vec<KeyboardLayout>,
}

impl Answer for KeyboardLayouts {}

/// How the touchpad moves the pointer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Touchpad {
    pub tap: bool,
    pub natural_scroll: bool,
    pub speed: i8,
}

/// How the mouse does.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Mouse {
    pub natural_scroll: bool,
    pub speed: i8,
    pub acceleration: bool,
}

/// `ic os pointer status --json`, and what `ic os pointer set --json` says after a change: each null while none is plugged
/// in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PointerStatus {
    pub touchpad: Option<Touchpad>,
    pub mouse: Option<Mouse>,
    pub high_visibility: bool,
}

impl Answer for PointerStatus {
    fn valid(&self) -> bool {
        let speeds = [
            self.touchpad.as_ref().map(|touchpad| touchpad.speed),
            self.mouse.as_ref().map(|mouse| mouse.speed),
        ];
        speeds
            .into_iter()
            .flatten()
            .all(|speed| (-100..=100).contains(&speed))
    }
}

/// `ic os clock status --json`: the time zone this machine shows its time in, and whether its clock is set from the
/// network now.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClockStatus {
    pub timezone: String,
    pub synced: bool,
}

impl Answer for ClockStatus {}

/// `ic os clock zones --json`: every time zone it knows.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimeZones {
    pub zones: Vec<String>,
}

impl Answer for TimeZones {}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DriveKind {
    Usb,
    Card,
    Other,
}

/// One removable drive as `ic os drives list --json` says it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Drive {
    pub device: String,
    pub label: Option<String>,
    pub size: u64,
    pub filesystem: Option<String>,
    pub mounted_at: Option<String>,
    pub read_only: bool,
    pub model: Option<String>,
    pub kind: DriveKind,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Drives {
    pub drives: Vec<Drive>,
}

impl Answer for Drives {}

/// What an entry on a drive is: a symbolic link is never followed, so it is a `link`, whatever it points at.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DriveEntryKind {
    Folder,
    File,
    Link,
    Other,
}

/// One entry of a drive's folder, as `ic os drives files --json` says it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveEntry {
    pub name: String,
    pub kind: DriveEntryKind,
    /// Bytes, for a file.
    pub size: Option<u64>,
    /// Last changed, in milliseconds since the epoch.
    pub modified: Option<u64>,
    /// What a file manager hides: a dot file, or what Windows and macOS keep on a stick for themselves.
    pub hidden: bool,
}

/// One folder of a drive: `path` from the drive's top (empty there), folders first, then by name.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveFiles {
    pub device: String,
    pub mounted_at: String,
    pub path: String,
    pub entries: Vec<DriveEntry>,
    pub truncated: bool,
}

impl Answer for DriveFiles {
    /// Every entry is a name a folder can hold: never empty, never a path.
    fn valid(&self) -> bool {
        self.entries
            .iter()
            .all(|entry| !entry.name.is_empty() && !entry.name.contains('/'))
    }
}

/// How far a copy has got, as `ic os drives import --json` prints it every few seconds.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Progress {
    pub bytes: u64,
    pub total: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
struct ProgressLine {
    progress: Progress,
}

/// What a copy brought in: the folder inside the sandbox, and how many bytes in how many files.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Imported {
    pub device: String,
    pub sandbox: String,
    pub path: String,
    pub bytes: u64,
    pub files: u64,
}

/* RUNNING `ic os`. */

/// `ic os <args>`, from the OS's own ic, to its exit or killed at `limit` with all it started; `input` on its stdin.
fn call<S: AsRef<str>>(
    image: &Image,
    args: &[S],
    input: Option<&[u8]>,
    limit: Duration,
) -> Result<Ran, String> {
    let borrowed: Vec<&str> = args.iter().map(AsRef::as_ref).collect();
    let command = os::ic_os_command(image, &borrowed)?;
    let ran = match input {
        Some(input) => intentic_ic_client::ask_with_input(command, input, limit),
        None => intentic_ic_client::ask(command, limit),
    }
    .map_err(|error| format!("ic os would not run: {error}"))?;
    if ran.timed_out {
        return Err(format!(
            "{} did not answer within {}s",
            said_as(&borrowed),
            limit.as_secs()
        ));
    }
    Ok(ran)
}

/// A call as its errors name it: ic and its verb, up to the first flag. Pure.
fn said_as<S: AsRef<str>>(args: &[S]) -> String {
    let verb: Vec<&str> = args
        .iter()
        .map(AsRef::as_ref)
        .take_while(|part| !part.starts_with('-'))
        .collect();
    format!("ic {}", verb.join(" "))
}

/// ic says there is nothing here for this card: not Intentic OS, or (a screen verb) an edition with no screen. Pure.
fn not_here(code: Option<i32>, screen: bool) -> bool {
    code == Some(EXIT_NOT_OS) || (screen && code == Some(EXIT_NO_SCREEN))
}

/// A read: none where ic says there is nothing here for it ([`not_here`]), `Err` with ic's words when it failed.
fn read<T: Answer, S: AsRef<str>>(
    image: &Image,
    args: &[S],
    limit: Duration,
    screen: bool,
) -> Result<Option<T>, String> {
    let ran = call(image, args, None, limit)?;
    if not_here(ran.code, screen) {
        return Ok(None);
    }
    let what = said_as(args);
    if !ran.success() {
        return Err(ran.why(&what));
    }
    answer(&ran.answer)
        .map(Some)
        .ok_or_else(|| format!("{what} said nothing this app can read"))
}

/// A change: what ic printed when it was made, `Err` with ic's words when it was not.
fn change<S: AsRef<str>>(image: &Image, args: &[S], limit: Duration) -> Result<Ran, String> {
    made(call(image, args, None, limit)?, args)
}

/// The same of one that ran.
fn made<S: AsRef<str>>(ran: Ran, args: &[S]) -> Result<Ran, String> {
    match ran.code {
        Some(0) => Ok(ran),
        Some(EXIT_NOT_OS) => Err(NOT_OS.into()),
        Some(EXIT_NO_SCREEN) => Err(NO_SCREEN.into()),
        _ => Err(ran.why(&said_as(args))),
    }
}

/// `job` with the OS's own ic, on a thread that may block: every call waits on a child.
async fn off_thread<T: Send + 'static>(
    job: impl FnOnce(&Image) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || job(&Image::installed()))
        .await
        .map_err(|error| error.to_string())?
}

fn intentic_os() -> Result<(), String> {
    if os::is_intentic_os() {
        Ok(())
    } else {
        Err(NOT_OS.into())
    }
}

/* THE STATUS BAR'S THREE READS, blocking: the commands below and the shell's status feed (shell/status.rs) ask the same. */

/// `ic os network status --json`. BLOCKING. None where ic says this is not Intentic OS.
pub(crate) fn network_status(image: &Image) -> Result<Option<NetworkStatus>, String> {
    read(image, &NETWORK_STATUS_ARGS, READ_LIMIT, false)
}

/// `ic os sound status --json`. BLOCKING. None where ic says this is not Intentic OS.
pub(crate) fn sound_status(image: &Image) -> Result<Option<SoundStatus>, String> {
    read(image, &SOUND_STATUS_ARGS, READ_LIMIT, false)
}

/* THE NETWORK. */

/// `ic os network status --json`. Null on a computer that is not Intentic OS.
#[tauri::command]
pub async fn os_network_status() -> Result<Option<NetworkStatus>, String> {
    if !os::is_intentic_os() {
        return Ok(None);
    }
    off_thread(network_status).await
}

/// `ic os network wifi list --json`: rescans first, so it takes a few seconds. Null on a computer that is not Intentic OS.
#[tauri::command]
pub async fn os_wifi_list() -> Result<Option<WifiList>, String> {
    if !os::is_intentic_os() {
        return Ok(None);
    }
    off_thread(|image| read(image, &WIFI_LIST_ARGS, WIFI_LIST_LIMIT, false)).await
}

/// How joining a network went. `needsPassword`: it asks for one and none was given; `wrongPassword`: the one given was
/// refused; `failed`: something else, in ic's words.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WifiJoin {
    pub outcome: &'static str,
    pub reason: Option<String>,
}

/// The join's outcome from ic's exit. Pure.
fn join_from(ran: &Ran, with_password: bool) -> WifiJoin {
    let (outcome, reason) = match ran.code {
        Some(0) => ("joined", None),
        Some(EXIT_WIFI_PASSWORD) if with_password => ("wrongPassword", None),
        Some(EXIT_WIFI_PASSWORD) => ("needsPassword", None),
        Some(EXIT_NOT_OS) => ("notOs", None),
        _ => ("failed", Some(ran.why("ic os network wifi connect"))),
    };
    WifiJoin { outcome, reason }
}

/// `ic os network wifi connect [--password-stdin] -- <ssid>`: a known network or an open one joins without a password;
/// one that wants a password answers `needsPassword`, and the page asks the person and comes back with it. The
/// password goes on ic's stdin, never on its command line.
#[tauri::command]
pub async fn os_wifi_connect(ssid: String, password: Option<String>) -> Result<WifiJoin, String> {
    intentic_os()?;
    let password = password.filter(|password| !password.is_empty());
    if let Some(password) = &password {
        check_password(password)?;
    }
    let with_password = password.is_some();
    let args = wifi_connect_args(&ssid, with_password)?;
    off_thread(move |image| {
        let line = password.map(|password| format!("{password}\n").into_bytes());
        let ran = call(image, &args, line.as_deref(), WIFI_JOIN_LIMIT)?;
        Ok(join_from(&ran, with_password))
    })
    .await
}

/// `ic os network wifi forget -- <ssid>`: this computer no longer rejoins it by itself.
#[tauri::command]
pub async fn os_wifi_forget(ssid: String) -> Result<(), String> {
    intentic_os()?;
    let args = wifi_forget_args(&ssid)?;
    off_thread(move |image| change(image, &args, CHANGE_LIMIT).map(drop)).await
}

/// `ic os network wifi on|off`.
#[tauri::command]
pub async fn os_wifi_radio(on: bool) -> Result<(), String> {
    intentic_os()?;
    off_thread(move |image| change(image, &wifi_radio_args(on), CHANGE_LIMIT).map(drop)).await
}

/* THE SOUND. */

/// `ic os sound status --json`. Null on a computer that is not Intentic OS.
#[tauri::command]
pub async fn os_sound_status() -> Result<Option<SoundStatus>, String> {
    if !os::is_intentic_os() {
        return Ok(None);
    }
    off_thread(sound_status).await
}

/// `ic os sound set [--volume N] [--mute|--unmute] --json`: the status after, or null where ic printed none this app
/// can read (the page reads it again).
#[tauri::command]
pub async fn os_sound_set(
    volume: Option<f64>,
    muted: Option<bool>,
) -> Result<Option<SoundStatus>, String> {
    intentic_os()?;
    let args = sound_set_args(volume, muted)?;
    off_thread(move |image| Ok(answer(&change(image, &args, CHANGE_LIMIT)?.answer))).await
}

/// `ic os sound outputs --json`. Null on a computer that is not Intentic OS.
#[tauri::command]
pub async fn os_sound_outputs() -> Result<Option<SoundOutputs>, String> {
    if !os::is_intentic_os() {
        return Ok(None);
    }
    off_thread(|image| read(image, &SOUND_OUTPUTS_ARGS, READ_LIMIT, false)).await
}

/// `ic os sound output <id>`: play through that one from now on.
#[tauri::command]
pub async fn os_sound_output(id: u32) -> Result<(), String> {
    intentic_os()?;
    off_thread(move |image| change(image, &sound_output_args(id), CHANGE_LIMIT).map(drop)).await
}

/// `ic os sound inputs --json`. Null on a computer that is not Intentic OS.
#[tauri::command]
pub async fn os_sound_inputs() -> Result<Option<SoundInputs>, String> {
    if !os::is_intentic_os() {
        return Ok(None);
    }
    off_thread(|image| read(image, &SOUND_INPUTS_ARGS, READ_LIMIT, false)).await
}

/// `ic os sound input <id>`: hear through that microphone from now on.
#[tauri::command]
pub async fn os_sound_input(id: u32) -> Result<(), String> {
    intentic_os()?;
    off_thread(move |image| change(image, &sound_input_args(id), CHANGE_LIMIT).map(drop)).await
}

/// `ic os sound set-input [--volume N] [--mute|--unmute] --json`: what the microphones are after, as [`os_sound_set`]
/// answers.
#[tauri::command]
pub async fn os_sound_set_input(
    volume: Option<f64>,
    muted: Option<bool>,
) -> Result<Option<SoundInputs>, String> {
    intentic_os()?;
    let args = sound_set_input_args(volume, muted)?;
    off_thread(move |image| Ok(answer(&change(image, &args, CHANGE_LIMIT)?.answer))).await
}

/// `ic os sound effects --json`. Null on a computer that is not Intentic OS.
#[tauri::command]
pub async fn os_sound_effects() -> Result<Option<SoundEffects>, String> {
    if !os::is_intentic_os() {
        return Ok(None);
    }
    off_thread(|image| read(image, &SOUND_EFFECTS_ARGS, READ_LIMIT, false)).await
}

/// `ic os sound set-effects [--fuller on|off] [--even on|off] [--surround on|off] --json`: all of them after, as
/// [`os_sound_set`] answers.
#[tauri::command]
pub async fn os_sound_set_effects(
    fuller: Option<bool>,
    even: Option<bool>,
    surround: Option<bool>,
) -> Result<Option<SoundEffects>, String> {
    intentic_os()?;
    let args = sound_set_effects_args(fuller, even, surround)?;
    off_thread(move |image| Ok(answer(&change(image, &args, CHANGE_LIMIT)?.answer))).await
}

/* THE SCREENS, THE KEYBOARD AND THE POINTER: none on the server edition, where ic exits IC_OS_NO_SCREEN_EXIT and the page
 * shows none. */

/// `ic os display list --json`. Null on a computer that is not Intentic OS, or has no screen.
#[tauri::command]
pub async fn os_display_list() -> Result<Option<DisplayList>, String> {
    if !os::is_intentic_os() {
        return Ok(None);
    }
    off_thread(|image| read(image, &DISPLAY_LIST_ARGS, READ_LIMIT, true)).await
}

/// `ic os display set <output> [--mode WxH@Hz] [--scale N]`.
#[tauri::command]
pub async fn os_display_set(
    output: String,
    mode: Option<Mode>,
    scale: Option<f64>,
) -> Result<(), String> {
    intentic_os()?;
    let args = display_set_args(&output, mode.as_ref(), scale, false)?;
    off_thread(move |image| change(image, &args, CHANGE_LIMIT).map(drop)).await
}

/// `ic os display arrange <output>:<x>,<y>…`: where the screens stand beside each other.
#[tauri::command]
pub async fn os_display_arrange(spots: Vec<Spot>) -> Result<(), String> {
    intentic_os()?;
    let args = display_arrange_args(&spots)?;
    off_thread(move |image| change(image, &args, CHANGE_LIMIT).map(drop)).await
}

/// `ic os display seen <output>`: a change of it was kept, by somebody who could read the question.
#[tauri::command]
pub async fn os_display_seen(output: String) -> Result<(), String> {
    intentic_os()?;
    off_thread(move |_| screen_seen(&output)).await
}

/* THE SCREENS, FOR shell/new_screen.rs, which has a thread of its own to wait on. */

/// The screens as they are now, none on an edition without any.
pub fn displays_now() -> Result<Vec<Display>, String> {
    let list = read::<DisplayList, _>(&Image::installed(), &DISPLAY_LIST_ARGS, READ_LIMIT, true)?;
    Ok(list.map(|list| list.outputs).unwrap_or_default())
}

/// Shows `output` in `mode`, until the next start or `kept` after that too.
pub fn show_mode(output: &str, mode: &Mode, kept: bool) -> Result<(), String> {
    let args = display_set_args(output, Some(mode), None, !kept)?;
    change(&Image::installed(), &args, CHANGE_LIMIT).map(drop)
}

pub fn screen_seen(output: &str) -> Result<(), String> {
    change(
        &Image::installed(),
        &display_seen_args(output)?,
        CHANGE_LIMIT,
    )
    .map(drop)
}

/// `ic os keyboard status --json`. Null on a computer that is not Intentic OS, or has no screen.
#[tauri::command]
pub async fn os_keyboard_status() -> Result<Option<KeyboardStatus>, String> {
    if !os::is_intentic_os() {
        return Ok(None);
    }
    off_thread(|image| read(image, &KEYBOARD_STATUS_ARGS, READ_LIMIT, true)).await
}

/// `ic os keyboard layouts --json`: every layout xkb knows (about 40 KB). Null where the status is.
#[tauri::command]
pub async fn os_keyboard_layouts() -> Result<Option<KeyboardLayouts>, String> {
    if !os::is_intentic_os() {
        return Ok(None);
    }
    off_thread(|image| read(image, &KEYBOARD_LAYOUTS_ARGS, READ_LIMIT, true)).await
}

/// `ic os keyboard set <layout> [--variant v]`.
#[tauri::command]
pub async fn os_keyboard_set(layout: String, variant: Option<String>) -> Result<(), String> {
    intentic_os()?;
    let args = keyboard_set_args(&layout, variant.as_deref())?;
    off_thread(move |image| change(image, &args, CHANGE_LIMIT).map(drop)).await
}

/// `ic os pointer status --json`. Null on a computer that is not Intentic OS, or has no screen.
#[tauri::command]
pub async fn os_pointer_status() -> Result<Option<PointerStatus>, String> {
    if !os::is_intentic_os() {
        return Ok(None);
    }
    off_thread(|image| read(image, &POINTER_STATUS_ARGS, READ_LIMIT, true)).await
}

/// `ic os pointer set touchpad|mouse [--tap on|off] [--natural-scroll on|off] [--speed=N] [--acceleration on|off]
/// --json`: the status after, or null where ic printed none this app can read.
#[tauri::command]
pub async fn os_pointer_set(
    device: PointerDevice,
    tap: Option<bool>,
    natural_scroll: Option<bool>,
    speed: Option<f64>,
    acceleration: Option<bool>,
) -> Result<Option<PointerStatus>, String> {
    intentic_os()?;
    let args = pointer_set_args(device, tap, natural_scroll, speed, acceleration)?;
    off_thread(move |image| Ok(answer(&change(image, &args, CHANGE_LIMIT)?.answer))).await
}

/// The cursor is shared by the mouse and touchpad, including devices connected later.
#[tauri::command]
pub async fn os_pointer_visibility(on: bool) -> Result<Option<PointerStatus>, String> {
    intentic_os()?;
    let args = [
        "os",
        "pointer",
        "high-visibility",
        if on { "on" } else { "off" },
        "--json",
    ];
    off_thread(move |image| Ok(answer(&change(image, &args, CHANGE_LIMIT)?.answer))).await
}

/* THE CLOCK, set from the network; the time zone it is shown in is the reader's. */

/// `ic os clock status --json`. Null on a computer that is not Intentic OS.
#[tauri::command]
pub async fn os_clock_status() -> Result<Option<ClockStatus>, String> {
    if !os::is_intentic_os() {
        return Ok(None);
    }
    off_thread(|image| read(image, &CLOCK_STATUS_ARGS, READ_LIMIT, false)).await
}

/// `ic os clock zones --json`: every zone the machine knows, some six hundred.
#[tauri::command]
pub async fn os_time_zones() -> Result<Option<TimeZones>, String> {
    if !os::is_intentic_os() {
        return Ok(None);
    }
    off_thread(|image| read(image, &TIME_ZONES_ARGS, READ_LIMIT, false)).await
}

/// `ic os clock set-timezone <zone>`.
#[tauri::command]
pub async fn os_time_zone_set(zone: String) -> Result<(), String> {
    intentic_os()?;
    let args = time_zone_set_args(&zone)?;
    off_thread(move |image| change(image, &args, CHANGE_LIMIT).map(drop)).await
}

/* THE DRIVES A PERSON PLUGS IN, watched by a thread of their own. */

/// What every window hears of the drives: the list whenever it changes ([`DrivesSeen`]).
pub const DRIVES_EVENT: &str = "desktop://os-drives";

/// How often the watcher asks ic which drives are in when the system cannot say it ([`follow_changes`]: no udevadm, no
/// findmnt), and how soon it asks again after ic failed to answer.
const WATCH_EVERY: Duration = Duration::from_secs(3);

/// How long the watcher lets the system's word settle before asking ic: one plug says itself several times over (the
/// disk, each partition, the mount that follows), and is asked about once.
const SETTLE: Duration = Duration::from_millis(250);

/// What the system says as the drives change, each line a nudge and nothing of it read: block devices coming, going or
/// changing (udev, after its rules ran), and the kernel's mount table changing (findmnt follows it). (2026-12-07) Until
/// then ic was asked every three seconds for as long as the app ran.
const FOLLOWERS: [&[&str]; 2] = [
    &["udevadm", "monitor", "--udev", "--subsystem-match=block"],
    &["findmnt", "--poll", "--noheadings"],
];

/// The drives plugged in, and which of them arrived since the reader last looked at the Drives card: the card lights
/// those up, and This device brings the card into view for them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DrivesSeen {
    pub drives: Vec<Drive>,
    pub fresh: Vec<String>,
}

/// The same drive as before: the same device holding the same stick, not another put in its place between two reads.
fn same_drive(one: &Drive, other: &Drive) -> bool {
    one.device == other.device && one.size == other.size && one.model == other.model
}

/// What changed between two reads of the drives.
#[derive(Debug, Default, PartialEq, Eq)]
struct Turn {
    /// Plugged in since the last read, each worth a notification.
    arrived: Vec<Drive>,
    /// Gone since the last read: their notifications come down.
    left: Vec<String>,
    /// The windows are told again.
    changed: bool,
}

/// What the watcher knows.
#[derive(Debug, Default)]
struct Watch {
    /// What the last read listed; none before the first, whose drives were already in and are nobody's news.
    known: Option<Vec<Drive>>,
    /// Devices plugged in since, not yet seen on the Drives card.
    fresh: BTreeSet<String>,
}

impl Watch {
    /// Take a read of the drives. Pure.
    fn take(&mut self, drives: Vec<Drive>) -> Turn {
        let Some(known) = self.known.replace(drives.clone()) else {
            return Turn {
                changed: true,
                ..Turn::default()
            };
        };
        let arrived: Vec<Drive> = drives
            .iter()
            .filter(|drive| !known.iter().any(|old| same_drive(old, drive)))
            .cloned()
            .collect();
        let left: Vec<String> = known
            .iter()
            .filter(|old| !drives.iter().any(|drive| same_drive(old, drive)))
            .map(|old| old.device.clone())
            .collect();
        let fresh_before = self.fresh.clone();
        for device in &left {
            self.fresh.remove(device);
        }
        for drive in &arrived {
            self.fresh.insert(drive.device.clone());
        }
        Turn {
            changed: drives != known || self.fresh != fresh_before,
            arrived,
            left,
        }
    }

    /// The reader has seen these on the Drives card, or copied or ejected them: they are news no more. Answers whether
    /// any was. Pure.
    fn seen(&mut self, devices: &[String]) -> bool {
        // Every one taken out: `any` would stop at the first.
        let mut any = false;
        for device in devices {
            any |= self.fresh.remove(device);
        }
        any
    }

    fn snapshot(&self) -> Option<DrivesSeen> {
        self.known.as_ref().map(|drives| DrivesSeen {
            drives: drives.clone(),
            fresh: self.fresh.iter().cloned().collect(),
        })
    }
}

static WATCH: LazyLock<Mutex<Watch>> = LazyLock::new(Mutex::default);

fn watch() -> MutexGuard<'static, Watch> {
    WATCH.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The removable drives open on this computer, as the watcher last read them: what each is called (its label, else its
/// model, else its device) and where it is mounted. The file picker offers each as a place (picker.rs). Nothing before
/// the first read, and nothing anywhere but Intentic OS.
pub fn mounted_drives() -> Vec<(String, PathBuf)> {
    let Some(seen) = watch().snapshot() else {
        return Vec::new();
    };
    seen.drives
        .into_iter()
        .filter_map(|drive| {
            let at = PathBuf::from(drive.mounted_at?);
            let name = drive
                .label
                .filter(|label| !label.trim().is_empty())
                .or(drive.model.filter(|model| !model.trim().is_empty()))
                .unwrap_or(drive.device);
            Some((name, at))
        })
        .collect()
}

/// The words of a drive's notification, in the reader's language: the page hands them over (`os_drive_words`), since
/// this side has no translations; English until a page has. `{name}` is the drive's label, else its model.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveWords {
    pub usb_named: String,
    pub usb: String,
    pub card_named: String,
    pub card: String,
    pub other_named: String,
    pub other: String,
    pub body: String,
}

impl Default for DriveWords {
    fn default() -> DriveWords {
        DriveWords {
            usb_named: "USB drive {name} plugged in".into(),
            usb: "USB drive plugged in".into(),
            card_named: "Memory card {name} put in".into(),
            card: "Memory card put in".into(),
            other_named: "Drive {name} plugged in".into(),
            other: "Drive plugged in".into(),
            body: "Choose where it goes".into(),
        }
    }
}

/// The longest a notification's line may be: a lock screen's worth.
const WORDS_MAX: usize = 120;
/// The longest a drive's name may be in one: a label is 11 characters on a FAT stick, a model a few words.
const NAME_MAX: usize = 48;

impl DriveWords {
    /// Lines a notification can carry, each naming the drive where it is to. Pure.
    fn valid(&self) -> bool {
        let line = |text: &str| {
            (1..=WORDS_MAX).contains(&text.chars().count()) && !text.chars().any(char::is_control)
        };
        [&self.usb_named, &self.card_named, &self.other_named]
            .iter()
            .all(|named| line(named) && named.contains("{name}"))
            && [&self.usb, &self.card, &self.other, &self.body]
                .iter()
                .all(|text| line(text))
    }
}

static WORDS: LazyLock<Mutex<DriveWords>> = LazyLock::new(Mutex::default);

/// What a person calls a drive: its label, else its model, without anything a notification cannot show. Pure.
fn drive_name(drive: &Drive) -> Option<String> {
    [&drive.label, &drive.model]
        .into_iter()
        .flatten()
        .map(|name| {
            name.chars()
                .filter(|character| !character.is_control())
                .collect::<String>()
                .trim()
                .chars()
                .take(NAME_MAX)
                .collect::<String>()
        })
        .find(|name| !name.is_empty())
}

/// The notification a drive's notice is kept under, so the same drive replaces it and its leaving takes it down.
fn notice_key(device: &str) -> String {
    format!("os-drive:{device}")
}

/// The notification for a drive just plugged in: a press opens Drives in the system settings, which says where it can go. Pure.
fn notice_for(words: &DriveWords, drive: &Drive) -> NoticeArgs {
    let (named, plain) = match drive.kind {
        DriveKind::Usb => (&words.usb_named, &words.usb),
        DriveKind::Card => (&words.card_named, &words.card),
        DriveKind::Other => (&words.other_named, &words.other),
    };
    let title = match drive_name(drive) {
        Some(name) => named.replace("{name}", &name),
        None => plain.clone(),
    };
    NoticeArgs {
        key: notice_key(&drive.device),
        kind: NoticeKind::Asks,
        title,
        body: Some(words.body.clone()),
        path: Some(crate::notice::DRIVES.to_string()),
        silent: false,
    }
}

fn tell(app: &AppHandle, seen: Option<DrivesSeen>) {
    if let Some(seen) = seen {
        if let Err(error) = app.emit(DRIVES_EVENT, &seen) {
            eprintln!("intentic: the windows could not be told about the drives: {error}");
        }
    }
}

/// A drive is settled (copied, ejected, seen): no longer fresh, and its notification comes down.
fn settle(app: &AppHandle, devices: &[String]) {
    let snapshot = {
        let mut watch = watch();
        watch.seen(devices).then(|| watch.snapshot()).flatten()
    };
    for device in devices {
        crate::notice::withdraw(app, &notice_key(device));
    }
    tell(app, snapshot);
}

/// One read of the drives, and what follows from it. False once ic says this is not Intentic OS: nothing to watch.
fn round(app: &AppHandle, failing: &mut bool) -> bool {
    let drives = match read::<Drives, _>(&Image::installed(), &DRIVES_LIST_ARGS, READ_LIMIT, false)
    {
        Ok(Some(list)) => list.drives,
        Ok(None) => return false,
        Err(error) => {
            // Said once when it starts failing, not every few seconds while it goes on.
            if !std::mem::replace(failing, true) {
                eprintln!("intentic: the drives could not be read: {error}");
            }
            return true;
        }
    };
    *failing = false;
    let (turn, snapshot) = {
        let mut watch = watch();
        let turn = watch.take(drives);
        let snapshot = turn.changed.then(|| watch.snapshot()).flatten();
        (turn, snapshot)
    };
    tell(app, snapshot);
    for device in &turn.left {
        crate::notice::withdraw(app, &notice_key(device));
    }
    if !turn.arrived.is_empty() {
        let words = WORDS.lock().unwrap_or_else(PoisonError::into_inner).clone();
        for drive in &turn.arrived {
            crate::notice::show(app, notice_for(&words, drive));
        }
    }
    true
}

/// Start watching the drives (lib.rs, once the app's notifications are managed). Nothing anywhere but Intentic OS.
pub fn start(app: &AppHandle) {
    if !os::is_intentic_os() {
        return;
    }
    scanners::start(app);
    let app = app.clone();
    let spawned = std::thread::Builder::new()
        .name("os-drives".into())
        .spawn(move || {
            let mut failing = false;
            if !round(&app, &mut failing) {
                return;
            }
            if let Some(mut follow) = follow_changes() {
                let watching = watch_nudged(&follow.nudges, failing, || {
                    let going = round(&app, &mut failing);
                    (going, failing)
                });
                for child in &mut follow.children {
                    let _ = child.kill();
                    let _ = child.wait();
                }
                if !watching {
                    return;
                }
                eprintln!("intentic: the system stopped saying when drives change; they are asked about every few seconds");
            }
            // allow(product-polling): no udevadm or findmnt to follow on this system (or both ended), so ic is asked every few seconds as before
            while round(&app, &mut failing) {
                std::thread::sleep(WATCH_EVERY);
            }
        });
    if let Err(error) = spawned {
        eprintln!("intentic: no thread to watch the drives: {error}");
    }
}

/// The system's followers ([`FOLLOWERS`]) that started, and one nudge per line any of them writes.
struct Followed {
    nudges: std::sync::mpsc::Receiver<()>,
    children: Vec<std::process::Child>,
}

/// Start following the drives' changes; `None` when no follower could be started.
fn follow_changes() -> Option<Followed> {
    use std::io::BufRead as _;
    let (nudge, nudges) = std::sync::mpsc::channel::<()>();
    let mut children = Vec::new();
    for follower in FOLLOWERS {
        let Some((program, args)) = follower.split_first() else {
            continue;
        };
        let spawned = std::process::Command::new(program)
            .args(args)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .spawn();
        let Ok(mut child) = spawned else {
            continue;
        };
        let Some(stdout) = child.stdout.take() else {
            continue;
        };
        let nudge = nudge.clone();
        std::thread::spawn(move || {
            for line in std::io::BufReader::new(stdout).lines() {
                if line.is_err() || nudge.send(()).is_err() {
                    return;
                }
            }
        });
        children.push(child);
    }
    (!children.is_empty()).then_some(Followed { nudges, children })
}

/// The drives read again each time `nudges` says they may have changed, once a burst has settled ([`SETTLE`]), and again
/// after [`WATCH_EVERY`] while the last read failed (`failed`, then what `round` answers beside whether to go on).
/// Answers true when the nudges ended (every follower gone), false when `round` said to stop.
fn watch_nudged(
    nudges: &std::sync::mpsc::Receiver<()>,
    mut failed: bool,
    mut round: impl FnMut() -> (bool, bool),
) -> bool {
    use std::sync::mpsc::RecvTimeoutError;
    loop {
        let nudged = if failed {
            // A retry after ic failed to answer, not a schedule: a nudge still reads at once.
            nudges.recv_timeout(WATCH_EVERY)
        } else {
            nudges.recv().map_err(|_| RecvTimeoutError::Disconnected)
        };
        if nudged == Err(RecvTimeoutError::Disconnected) {
            return true;
        }
        while nudges.recv_timeout(SETTLE).is_ok() {}
        let (going, failing) = round();
        if !going {
            return false;
        }
        failed = failing;
    }
}

/// The drives plugged in and which are fresh, as the watcher last read them; read now where it has not yet. Null on a
/// computer that is not Intentic OS.
#[tauri::command]
pub async fn os_drives_list() -> Result<Option<DrivesSeen>, String> {
    if !os::is_intentic_os() {
        return Ok(None);
    }
    let snapshot = watch().snapshot();
    if snapshot.is_some() {
        return Ok(snapshot);
    }
    off_thread(|image| {
        Ok(
            read::<Drives, _>(image, &DRIVES_LIST_ARGS, READ_LIMIT, false)?.map(|list| {
                DrivesSeen {
                    drives: list.drives,
                    fresh: Vec::new(),
                }
            }),
        )
    })
    .await
}

/// The reader has seen these drives on the Drives card: no longer lit up, and their notifications come down.
#[tauri::command]
pub fn os_drives_seen(app: AppHandle, devices: Vec<String>) {
    settle(&app, &devices);
}

/// The page's words for a drive's notification, in the reader's language (its i18n catalog): a window hands them over
/// as it starts, and each language change after.
#[tauri::command]
pub fn os_drive_words(words: DriveWords) -> Result<(), String> {
    if !words.valid() {
        return Err(
            "a drive's notification is a few words on a line, with {name} where named".into(),
        );
    }
    *WORDS.lock().unwrap_or_else(PoisonError::into_inner) = words;
    Ok(())
}

/// `ic os drives eject <device>`: unmounted, everything written out, and powered off, so it can be pulled out.
#[tauri::command]
pub async fn os_drive_eject(app: AppHandle, device: String) -> Result<(), String> {
    intentic_os()?;
    let args = drive_eject_args(&device)?;
    off_thread(move |image| change(image, &args, EJECT_LIMIT).map(drop)).await?;
    settle(&app, &[device]);
    Ok(())
}

/// `ic os drives files <device> [--path <folder>] --json`: one folder of the drive, its top unless `path` names one. ic
/// opens the drive read-only the first time, and leaves it open for the next folder.
#[tauri::command]
pub async fn os_drive_files(device: String, path: Option<String>) -> Result<DriveFiles, String> {
    intentic_os()?;
    let path = path.filter(|path| !path.is_empty());
    let args = drive_files_args(&device, path.as_deref())?;
    off_thread(move |image| read(image, &args, FILES_LIMIT, false)?.ok_or_else(|| NOT_OS.into()))
        .await
}

/* A COPY OFF A DRIVE INTO A SANDBOX: minutes or hours long, one at a time, followed by every window. */

/// What every window hears of a copy ([`Copying`]).
pub const IMPORT_EVENT: &str = "desktop://os-drive-import";

/// The run a copy streams under (`desktop://run`, its transcript, what `run_stop` stops).
pub const IMPORT_RUN: &str = "os-drive-import";

/// How a copy ended, for the window that asked and every window following it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportEnd {
    pub device: String,
    pub sandbox: String,
    /// `done`: copied ([`Imported`] says what). `noRoom`: it would not fit, and nothing was copied. `stopped`: the
    /// reader stopped it. `failed`: it stopped of itself. `notOs`: ic says this is not Intentic OS. `busy`: another copy
    /// was running, and this one never started.
    pub outcome: &'static str,
    pub copied: Option<Imported>,
    pub code: Option<i32>,
    pub timed_out: bool,
    /// Why it stopped, in ic's words: for `noRoom`, how much it needs and how much is free.
    pub reason: Option<String>,
    pub log: Option<String>,
    /// ic ran, so its progress and this end reached every window.
    pub ran: bool,
}

/// What every window hears of a copy, in order: `started`, `progress` every few seconds, then `exit`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Copying {
    Started {
        device: String,
        sandbox: String,
    },
    Progress {
        device: String,
        sandbox: String,
        bytes: u64,
        total: u64,
    },
    Exit(ImportEnd),
}

/// What a copy said that its ending is read from: its result line, and ic's words on stderr.
#[derive(Debug, Default)]
struct ImportReading {
    copied: Option<Imported>,
}

impl ImportReading {
    /// One line of the copy; answers the progress it reports, when it is a progress line. Pure.
    fn hear(&mut self, stream: Stream, line: &str) -> Option<Progress> {
        if stream == Stream::Stderr {
            return None;
        }
        let line = line.trim();
        if let Ok(said) = serde_json::from_str::<ProgressLine>(line) {
            return Some(said.progress);
        }
        if let Ok(copied) = serde_json::from_str::<Imported>(line) {
            self.copied = Some(copied);
        }
        None
    }

    /// How the copy ended, from ic's exit, what it said on the way and `why` it stopped. Pure.
    fn end(
        &self,
        device: String,
        sandbox: String,
        code: Option<i32>,
        timed_out: bool,
        log: Option<String>,
        why: Option<String>,
    ) -> ImportEnd {
        let outcome = match code {
            Some(0) if !timed_out => "done",
            Some(EXIT_NO_ROOM) => "noRoom",
            Some(EXIT_NOT_OS) => "notOs",
            // Killed with no exit of its own and not by the limit: the reader's Stop.
            None if !timed_out => "stopped",
            _ => "failed",
        };
        ImportEnd {
            device,
            sandbox,
            outcome,
            copied: (outcome == "done").then(|| self.copied.clone()).flatten(),
            code,
            timed_out,
            reason: why.filter(|_| matches!(outcome, "noRoom" | "failed")),
            log,
            ran: true,
        }
    }
}

/// A copy refused before it began: another is running. Told to no window. Pure.
fn import_refused(device: String, sandbox: String) -> ImportEnd {
    ImportEnd {
        device,
        sandbox,
        outcome: "busy",
        copied: None,
        code: None,
        timed_out: false,
        reason: None,
        log: None,
        ran: false,
    }
}

static IMPORTING: AtomicBool = AtomicBool::new(false);

/// The one copy at a time, given back when dropped.
struct ImportClaim(());

impl Drop for ImportClaim {
    fn drop(&mut self) {
        IMPORTING.store(false, Ordering::SeqCst);
    }
}

fn claim_import() -> Option<ImportClaim> {
    if IMPORTING.swap(true, Ordering::SeqCst) {
        None
    } else {
        Some(ImportClaim(()))
    }
}

/// Run the copy with the OS's own ic and tell every window how far it got ([`IMPORT_EVENT`]). BLOCKING, for as long as
/// the copy takes. `Err` only when it never started.
fn import(
    app: &AppHandle,
    image: &Image,
    args: &[String],
    device: String,
    sandbox: String,
) -> Result<ImportEnd, String> {
    let borrowed: Vec<&str> = args.iter().map(String::as_str).collect();
    let command = os::ic_os_command(image, &borrowed)?;
    let _ = app.emit(
        IMPORT_EVENT,
        Copying::Started {
            device: device.clone(),
            sandbox: sandbox.clone(),
        },
    );
    let reading = Arc::new(Mutex::new(ImportReading::default()));
    let heard: Heard = {
        let app = app.clone();
        let reading = Arc::clone(&reading);
        let (device, sandbox) = (device.clone(), sandbox.clone());
        Arc::new(move |stream: Stream, line: &Line| {
            let progress = reading
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .hear(stream, &line.text);
            if let Some(Progress { bytes, total }) = progress {
                let _ = app.emit(
                    IMPORT_EVENT,
                    Copying::Progress {
                        device: device.clone(),
                        sandbox: sandbox.clone(),
                        bytes,
                        total,
                    },
                );
            }
        })
    };
    let ended = match scripts::run_command_heard(
        app,
        IMPORT_RUN,
        "ic os drives import",
        command,
        Some(IMPORT_LIMIT),
        Some(heard),
    ) {
        Ok(ended) => ended,
        Err(error) => {
            // The windows were told it began: they are told it is over, with why.
            let _ = app.emit(
                IMPORT_EVENT,
                Copying::Exit(ImportEnd {
                    outcome: "failed",
                    reason: Some(error.clone()),
                    ..import_refused(device, sandbox)
                }),
            );
            return Err(error);
        }
    };
    let end = reading.lock().unwrap_or_else(PoisonError::into_inner).end(
        device,
        sandbox,
        ended.code,
        ended.timed_out,
        ended.log,
        ended.said.why(),
    );
    let _ = app.emit(IMPORT_EVENT, Copying::Exit(end.clone()));
    if end.outcome == "done" {
        settle(app, std::slice::from_ref(&end.device));
    }
    Ok(end)
}

/// `ic os drives import <device> --to <sandbox> [--path <folder>] [--from <on the drive>] --json`: everything on the
/// drive copied into the sandbox, or only the folder or file `from` names, into `/work/Imports/<label>-<date>/` unless a
/// folder is named. Answered `busy` while another copy runs.
#[tauri::command]
pub async fn os_drive_import(
    app: AppHandle,
    device: String,
    sandbox: String,
    path: Option<String>,
    from: Option<String>,
) -> Result<ImportEnd, String> {
    intentic_os()?;
    let path = path.filter(|path| !path.trim().is_empty());
    let from = from.filter(|from| !from.is_empty());
    let args = drive_import_args(&device, &sandbox, path.as_deref(), from.as_deref())?;
    let Some(claim) = claim_import() else {
        return Ok(import_refused(device, sandbox));
    };
    off_thread(move |image| {
        let _claim = claim;
        import(&app, image, &args, device, sandbox)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use intentic_bounded::Captured;
    use serde_json::{json, Value};

    /// One plug says itself several times over: read once. The followers ending ends the watch, answered true so the
    /// caller falls back to asking on the clock.
    #[test]
    fn a_burst_of_nudges_reads_the_drives_once_and_the_followers_ending_ends_the_watch() {
        let (nudge, nudges) = std::sync::mpsc::channel();
        for _ in 0..3 {
            nudge.send(()).unwrap();
        }
        drop(nudge);
        let mut rounds = 0;
        assert!(watch_nudged(&nudges, false, || {
            rounds += 1;
            (true, false)
        }));
        assert_eq!(rounds, 1);
    }

    #[test]
    fn a_round_that_says_stop_ends_the_watch() {
        let (nudge, nudges) = std::sync::mpsc::channel();
        nudge.send(()).unwrap();
        drop(nudge);
        assert!(!watch_nudged(&nudges, false, || (false, false)));
    }

    fn strings(parts: &[&str]) -> Vec<String> {
        owned(parts)
    }

    /// What a builder answered, and the contract's array for it.
    type Case<'a> = (Result<Vec<String>, String>, &'a [&'a str]);

    /// The contract's argv builders (intentic-os.ts), array for array.
    #[test]
    fn each_verb_is_spelled_as_the_contract_spells_it() {
        assert_eq!(NETWORK_STATUS_ARGS, ["os", "network", "status", "--json"]);
        assert_eq!(WIFI_LIST_ARGS, ["os", "network", "wifi", "list", "--json"]);
        assert_eq!(SOUND_STATUS_ARGS, ["os", "sound", "status", "--json"]);
        assert_eq!(SOUND_OUTPUTS_ARGS, ["os", "sound", "outputs", "--json"]);
        assert_eq!(DISPLAY_LIST_ARGS, ["os", "display", "list", "--json"]);
        assert_eq!(KEYBOARD_STATUS_ARGS, ["os", "keyboard", "status", "--json"]);
        assert_eq!(
            KEYBOARD_LAYOUTS_ARGS,
            ["os", "keyboard", "layouts", "--json"]
        );
        assert_eq!(DRIVES_LIST_ARGS, ["os", "drives", "list", "--json"]);
        assert_eq!(SOUND_INPUTS_ARGS, ["os", "sound", "inputs", "--json"]);
        assert_eq!(SOUND_EFFECTS_ARGS, ["os", "sound", "effects", "--json"]);
        assert_eq!(POINTER_STATUS_ARGS, ["os", "pointer", "status", "--json"]);
        assert_eq!(CLOCK_STATUS_ARGS, ["os", "clock", "status", "--json"]);
        assert_eq!(TIME_ZONES_ARGS, ["os", "clock", "zones", "--json"]);
        let cases: [Case; 28] = [
            (
                sound_set_effects_args(Some(true), None, Some(false)),
                &[
                    "os",
                    "sound",
                    "set-effects",
                    "--fuller",
                    "on",
                    "--surround",
                    "off",
                    "--json",
                ],
            ),
            (Ok(sound_input_args(50)), &["os", "sound", "input", "50"]),
            (
                sound_set_input_args(Some(70.2), Some(false)),
                &[
                    "os",
                    "sound",
                    "set-input",
                    "--volume",
                    "70",
                    "--unmute",
                    "--json",
                ],
            ),
            (
                pointer_set_args(
                    PointerDevice::Touchpad,
                    Some(true),
                    Some(false),
                    Some(-34.7),
                    None,
                ),
                &[
                    "os",
                    "pointer",
                    "set",
                    "touchpad",
                    "--tap",
                    "on",
                    "--natural-scroll",
                    "off",
                    "--speed=-35",
                    "--json",
                ],
            ),
            (
                pointer_set_args(PointerDevice::Mouse, None, None, Some(-0.2), Some(false)),
                &[
                    "os",
                    "pointer",
                    "set",
                    "mouse",
                    "--speed=0",
                    "--acceleration",
                    "off",
                    "--json",
                ],
            ),
            (
                time_zone_set_args("America/Argentina/Buenos_Aires"),
                &[
                    "os",
                    "clock",
                    "set-timezone",
                    "America/Argentina/Buenos_Aires",
                ],
            ),
            (
                time_zone_set_args("Etc/GMT+5"),
                &["os", "clock", "set-timezone", "Etc/GMT+5"],
            ),
            (
                wifi_connect_args("Café: Guest", false),
                &["os", "network", "wifi", "connect", "--", "Café: Guest"],
            ),
            (
                wifi_connect_args("--forget-me", true),
                &[
                    "os",
                    "network",
                    "wifi",
                    "connect",
                    "--password-stdin",
                    "--",
                    "--forget-me",
                ],
            ),
            (
                wifi_forget_args("Office"),
                &["os", "network", "wifi", "forget", "--", "Office"],
            ),
            (Ok(wifi_radio_args(true)), &["os", "network", "wifi", "on"]),
            (
                Ok(wifi_radio_args(false)),
                &["os", "network", "wifi", "off"],
            ),
            (
                sound_set_args(Some(39.6), None),
                &["os", "sound", "set", "--volume", "40", "--json"],
            ),
            (
                sound_set_args(Some(0.0), Some(true)),
                &["os", "sound", "set", "--volume", "0", "--mute", "--json"],
            ),
            (
                sound_set_args(Some(-0.4), None),
                &["os", "sound", "set", "--volume", "0", "--json"],
            ),
            (
                sound_set_args(None, Some(false)),
                &["os", "sound", "set", "--unmute", "--json"],
            ),
            (Ok(sound_output_args(58)), &["os", "sound", "output", "58"]),
            (
                display_set_args(
                    "DP-2",
                    Some(&Mode {
                        width: 1920,
                        height: 1080,
                        refresh: 59.94,
                    }),
                    Some(1.25),
                    false,
                ),
                &[
                    "os",
                    "display",
                    "set",
                    "DP-2",
                    "--mode",
                    "1920x1080@59.94",
                    "--scale",
                    "1.25",
                ],
            ),
            (
                display_set_args("eDP-1", None, Some(2.0), true),
                &["os", "display", "set", "eDP-1", "--scale", "2", "--try"],
            ),
            (
                display_arrange_args(&[
                    Spot {
                        output: "eDP-1".into(),
                        x: 0,
                        y: 40,
                    },
                    Spot {
                        output: "HDMI-A-1".into(),
                        x: -1920,
                        y: 0,
                    },
                ]),
                &["os", "display", "arrange", "eDP-1:0,40", "HDMI-A-1:-1920,0"],
            ),
            (
                keyboard_set_args("de", Some("nodeadkeys")),
                &["os", "keyboard", "set", "de", "--variant", "nodeadkeys"],
            ),
            (
                keyboard_set_args("us", None),
                &["os", "keyboard", "set", "us"],
            ),
            (
                drive_import_args("/dev/sda1", "work", None, None),
                &[
                    "os",
                    "drives",
                    "import",
                    "/dev/sda1",
                    "--to",
                    "work",
                    "--json",
                ],
            ),
            (
                drive_import_args("/dev/mmcblk0p1", "my.box", Some("Photos/2026"), None),
                &[
                    "os",
                    "drives",
                    "import",
                    "/dev/mmcblk0p1",
                    "--to",
                    "my.box",
                    "--path",
                    "Photos/2026",
                    "--json",
                ],
            ),
            (
                drive_eject_args("/dev/sdb1"),
                &["os", "drives", "eject", "/dev/sdb1"],
            ),
            (
                drive_import_args("/dev/mmcblk0p1", "work", None, Some("DCIM/100CANON")),
                &[
                    "os",
                    "drives",
                    "import",
                    "/dev/mmcblk0p1",
                    "--to",
                    "work",
                    "--from",
                    "DCIM/100CANON",
                    "--json",
                ],
            ),
            (
                drive_files_args("/dev/sda1", None),
                &["os", "drives", "files", "/dev/sda1", "--json"],
            ),
            (
                drive_files_args("/dev/sda1", Some("Zdjęcia 2026/wakacje: Hel")),
                &[
                    "os",
                    "drives",
                    "files",
                    "/dev/sda1",
                    "--path",
                    "Zdjęcia 2026/wakacje: Hel",
                    "--json",
                ],
            ),
        ];
        for (args, expected) in cases {
            assert_eq!(args, Ok(strings(expected)), "{expected:?}");
        }
    }

    #[test]
    fn a_mode_is_written_to_three_decimals_at_most_as_the_contract_writes_it() {
        let mode = |refresh: f64| Mode {
            width: 2256,
            height: 1504,
            refresh,
        };
        assert_eq!(mode_arg(&mode(59.999)), "2256x1504@59.999");
        assert_eq!(mode_arg(&mode(60.0)), "2256x1504@60");
        assert_eq!(mode_arg(&mode(48.00049)), "2256x1504@48");
        assert_eq!(mode_arg(&mode(29.9814)), "2256x1504@29.981");
    }

    #[test]
    fn nothing_out_of_shape_reaches_ics_command_line() {
        for bad in ["", "-HDMI", "HDMI A", "HDMI/1", &"a".repeat(65)] {
            assert!(!is_output_name(bad), "{bad:?}");
        }
        for good in ["HDMI-A-1", "eDP-1", "DP-2", "Virtual.1"] {
            assert!(is_output_name(good), "{good:?}");
        }
        for bad in ["", "-de", "de nodeadkeys", "de;us", "de.x"] {
            assert!(!is_xkb_name(bad), "{bad:?}");
        }
        for good in ["us", "de", "nodeadkeys", "alt-intl", "dvorak+x"] {
            assert!(is_xkb_name(good), "{good:?}");
        }
        for bad in [
            "sda1",
            "/dev/",
            "/dev/-x",
            "/dev/../sda",
            "/dev/sda/1",
            "/dev/sd a",
        ] {
            assert!(!is_block_device(bad), "{bad:?}");
        }
        for good in ["/dev/sda1", "/dev/mmcblk0p1", "/dev/nvme0n1p2"] {
            assert!(is_block_device(good), "{good:?}");
        }
        for bad in ["", "-work", "a..b", "work/x", "my box"] {
            assert!(!is_sandbox_slug(bad), "{bad:?}");
        }
        for good in ["work", "my.box", "a_b-c"] {
            assert!(is_sandbox_slug(good), "{good:?}");
        }
        for bad in [
            "",
            "/Photos",
            "-x",
            "a/../b",
            "./a",
            "a//b",
            "a/",
            "a\0b",
            &"x".repeat(256),
        ] {
            assert!(!is_import_path(bad), "{bad:?}");
        }
        for good in ["Photos", "Photos/2026", "Fotos de mamá", "..hidden"] {
            assert!(is_import_path(good), "{good:?}");
        }
        for bad in [
            "",
            "/etc",
            "-rf",
            "DCIM/../..",
            "./DCIM",
            "DCIM//100CANON",
            "DCIM/",
            "a\0b",
            &"x".repeat(1025),
        ] {
            assert!(!is_drive_path(bad), "{bad:?}");
            assert!(drive_files_args("/dev/sda1", Some(bad)).is_err(), "{bad:?}");
            assert!(
                drive_import_args("/dev/sda1", "work", None, Some(bad)).is_err(),
                "{bad:?}"
            );
        }
        for good in [
            "DCIM",
            "DCIM/100CANON",
            "Zdjęcia: lato 2026",
            ".Trashes",
            &"x".repeat(1024),
        ] {
            assert!(is_drive_path(good), "{good:?}");
        }
        assert!(drive_files_args("sda1", None).is_err());
        assert!(is_ssid("Neighbours 5G"));
        assert!(is_ssid(&"é".repeat(16)));
        assert!(!is_ssid(&"é".repeat(17)));
        assert!(!is_ssid(""));
        assert!(!is_ssid("a\0b"));
        // Each builder refuses what its schema refuses, and a change that names nothing.
        assert!(wifi_connect_args("", false).is_err());
        assert!(wifi_forget_args(&"x".repeat(33)).is_err());
        assert!(sound_set_args(None, None).is_err());
        assert!(sound_set_args(Some(101.0), None).is_err());
        assert!(sound_set_args(Some(-1.0), None).is_err());
        assert!(sound_set_args(Some(f64::NAN), None).is_err());
        assert!(sound_set_input_args(None, None).is_err());
        assert!(sound_set_effects_args(None, None, None).is_err());
        for (device, tap, speed, acceleration) in [
            (PointerDevice::Touchpad, None, None, None),
            (PointerDevice::Touchpad, None, None, Some(false)),
            (PointerDevice::Mouse, Some(true), None, None),
            (PointerDevice::Mouse, None, Some(101.0), None),
            (PointerDevice::Mouse, None, Some(f64::NAN), None),
        ] {
            assert!(pointer_set_args(device, tap, None, speed, acceleration).is_err());
        }
        for bad in [
            "",
            "--help",
            "/etc/localtime",
            "Europe/../UTC",
            "Europe/",
            "Europe Warsaw",
            "1/2",
            "a/b/c/d",
        ] {
            assert!(time_zone_set_args(bad).is_err(), "{bad:?}");
        }
        assert!(display_set_args("DP-2", None, None, false).is_err());
        assert!(display_set_args("DP-2", None, Some(5.0), false).is_err());
        assert!(display_set_args("DP-2", None, Some(f64::NAN), false).is_err());
        assert!(display_set_args("--all", None, Some(1.0), false).is_err());
        let spot = |output: &str, x| Spot {
            output: output.into(),
            x,
            y: 0,
        };
        assert!(display_arrange_args(&[]).is_err());
        assert!(display_arrange_args(&[spot("--all", 0)]).is_err());
        assert!(display_arrange_args(&[spot("DP-2", i32::MIN)]).is_err());
        let flat = Mode {
            width: 0,
            height: 1080,
            refresh: 60.0,
        };
        assert!(display_set_args("DP-2", Some(&flat), None, false).is_err());
        assert!(keyboard_set_args("de", Some("--x")).is_err());
        assert!(drive_import_args("/dev/sda1", "work", Some("../etc"), None).is_err());
        assert!(drive_import_args("sda1", "work", None, None).is_err());
        assert!(drive_import_args("/dev/sda1", "-x", None, None).is_err());
        assert!(drive_eject_args("/dev/../sda").is_err());
        assert!(check_password("hunter22 with spaces").is_ok());
        assert!(check_password("two\nlines").is_err());
        assert!(check_password(&"x".repeat(257)).is_err());
    }

    /// Every number as a float, so ic's `60` and this app's `60.0` read the same.
    fn floats(value: Value) -> Value {
        match value {
            Value::Number(number) => json!(number.as_f64()),
            Value::Array(items) => Value::Array(items.into_iter().map(floats).collect()),
            Value::Object(fields) => Value::Object(
                fields
                    .into_iter()
                    .map(|(key, value)| (key, floats(value)))
                    .collect(),
            ),
            other => other,
        }
    }

    fn reads_as_printed<T: Answer + Serialize>(golden: &Value, key: &str) {
        let examples = golden[key].as_array().expect("the golden examples");
        assert!(!examples.is_empty(), "{key}");
        for example in examples {
            let read: T = answer(&format!("ic: a line first\n{example}\n"))
                .unwrap_or_else(|| panic!("{key}: {example}"));
            assert_eq!(
                floats(serde_json::to_value(read).unwrap()),
                floats(example.clone()),
                "{key}"
            );
        }
    }

    impl Answer for ProgressLine {}
    impl Answer for Imported {}

    impl Serialize for ProgressLine {
        fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
            json!({ "progress": self.progress }).serialize(serializer)
        }
    }

    /// The contract's examples of what `ic os` prints (_shared/sandbox-contract/golden/intentic-os.json): every one reads
    /// here, field for field.
    #[test]
    fn every_answer_the_contract_pins_reads_as_ic_printed_it() {
        let golden: Value = serde_json::from_str(include_str!(
            "../../../../_shared/sandbox-contract/golden/intentic-os.json"
        ))
        .expect("the golden file is JSON");
        reads_as_printed::<NetworkStatus>(&golden, "networkStatus");
        reads_as_printed::<WifiList>(&golden, "wifiList");
        reads_as_printed::<SoundStatus>(&golden, "soundStatus");
        reads_as_printed::<SoundOutputs>(&golden, "soundOutputs");
        reads_as_printed::<PowerStatus>(&golden, "powerStatus");
        reads_as_printed::<DisplayList>(&golden, "displayList");
        reads_as_printed::<KeyboardStatus>(&golden, "keyboardStatus");
        reads_as_printed::<KeyboardLayouts>(&golden, "keyboardLayouts");
        reads_as_printed::<SoundInputs>(&golden, "soundInputs");
        reads_as_printed::<SoundEffects>(&golden, "soundEffects");
        reads_as_printed::<PointerStatus>(&golden, "pointerStatus");
        reads_as_printed::<power::PowerState>(&golden, "powerState");
        reads_as_printed::<games::Games>(&golden, "gamesStatus");
        reads_as_printed::<ClockStatus>(&golden, "clockStatus");
        reads_as_printed::<TimeZones>(&golden, "timeZones");
        reads_as_printed::<usage::Usage>(&golden, "usage");
        reads_as_printed::<Drives>(&golden, "drives");
        reads_as_printed::<ProgressLine>(&golden, "driveImportProgress");
        reads_as_printed::<Imported>(&golden, "driveImport");
        reads_as_printed::<DriveFiles>(&golden, "driveFiles");
    }

    #[test]
    fn an_answer_out_of_shape_is_none() {
        assert_eq!(
            answer::<NetworkStatus>(r#"{"connected":true,"kind":"wifi","name":"x","signal":101}"#),
            None
        );
        assert_eq!(
            answer::<NetworkStatus>(
                r#"{"connected":true,"kind":"cable","name":null,"signal":null}"#
            ),
            None
        );
        assert_eq!(
            answer::<SoundStatus>(r#"{"volume":140,"muted":false,"output":null}"#),
            None
        );
        assert_eq!(
            answer::<SoundStatus>(r#"{"volume":40.5,"muted":false,"output":null}"#),
            None
        );
        assert_eq!(
            answer::<PointerStatus>(
                r#"{"touchpad":null,"mouse":{"naturalScroll":false,"speed":-101}}"#
            ),
            None
        );
        assert_eq!(
            answer::<PowerStatus>(r#"{"battery":true,"percent":101,"charging":false}"#),
            None
        );
        assert_eq!(
            answer::<PowerStatus>(r#"{"battery":"yes","percent":80,"charging":null}"#),
            None
        );
        assert_eq!(
            answer::<DisplayList>(
                r#"{"outputs":[{"name":"x","make":null,"model":null,"enabled":true,"current":{"width":0,"height":1,"refresh":60},"modes":[],"scale":1}]}"#
            ),
            None
        );
        assert_eq!(
            answer::<Drives>(
                r#"{"drives":[{"device":"/dev/sda1","label":null,"size":1,"filesystem":null,"mountedAt":null,"readOnly":false,"model":null,"kind":"floppy"}]}"#
            ),
            None
        );
        assert_eq!(answer::<KeyboardStatus>("us"), None);
        assert_eq!(answer::<WifiList>(""), None);
        // A key a newer ic adds is dropped.
        assert_eq!(
            answer::<KeyboardStatus>(
                r#"{"layout":"us","variant":null,"name":"English (US)","model":"pc105"}"#
            ),
            Some(KeyboardStatus {
                layout: "us".into(),
                variant: None,
                name: Some("English (US)".into()),
            })
        );
    }

    #[test]
    fn a_call_is_named_by_its_verb_and_ic_says_when_there_is_nothing_here() {
        assert_eq!(said_as(&WIFI_LIST_ARGS), "ic os network wifi list");
        assert_eq!(
            said_as(&wifi_connect_args("Office", true).unwrap()),
            "ic os network wifi connect"
        );
        assert!(not_here(Some(3), false));
        assert!(not_here(Some(4), true));
        assert!(!not_here(Some(4), false));
        assert!(!not_here(Some(0), true));
        assert!(!not_here(None, true));
    }

    fn ran(code: Option<i32>, stderr: &str) -> Ran {
        Ran::read(Captured {
            code,
            timed_out: false,
            stdout: String::new(),
            stderr: stderr.into(),
            cut: false,
        })
    }

    #[test]
    fn joining_says_whether_a_password_is_wanted_or_was_wrong() {
        let joined = |outcome: &'static str, reason: Option<&str>| WifiJoin {
            outcome,
            reason: reason.map(str::to_string),
        };
        assert_eq!(join_from(&ran(Some(0), ""), false), joined("joined", None));
        assert_eq!(join_from(&ran(Some(0), ""), true), joined("joined", None));
        assert_eq!(
            join_from(&ran(Some(5), "error: Office needs a password"), false),
            joined("needsPassword", None)
        );
        assert_eq!(
            join_from(&ran(Some(5), "error: the password was refused"), true),
            joined("wrongPassword", None)
        );
        assert_eq!(join_from(&ran(Some(3), ""), false), joined("notOs", None));
        assert_eq!(
            join_from(
                &ran(Some(1), "error: no network called Office in reach"),
                true
            ),
            joined("failed", Some("no network called Office in reach"))
        );
        assert_eq!(
            serde_json::to_value(joined("needsPassword", None)).unwrap(),
            json!({ "outcome": "needsPassword", "reason": null })
        );
    }

    fn drive(device: &str, label: Option<&str>, model: Option<&str>, kind: DriveKind) -> Drive {
        Drive {
            device: device.into(),
            label: label.map(str::to_string),
            size: 7_743_733_760,
            filesystem: Some("vfat".into()),
            mounted_at: None,
            read_only: false,
            model: model.map(str::to_string),
            kind,
        }
    }

    #[test]
    fn the_drives_in_at_the_first_read_are_nobodys_news_and_each_one_after_is() {
        let stick = drive("/dev/sda1", Some("KINGSTON"), None, DriveKind::Usb);
        let card = drive("/dev/mmcblk0p1", Some("CANON_DC"), None, DriveKind::Card);
        let mut watch = Watch::default();
        assert_eq!(watch.snapshot(), None, "nothing read yet");
        let first = watch.take(vec![stick.clone()]);
        assert_eq!((first.arrived.len(), first.changed), (0, true));
        assert_eq!(
            watch.snapshot(),
            Some(DrivesSeen {
                drives: vec![stick.clone()],
                fresh: vec![],
            })
        );
        // The same again: nothing to tell.
        assert_eq!(watch.take(vec![stick.clone()]), Turn::default());

        let second = watch.take(vec![stick.clone(), card.clone()]);
        assert_eq!(second.arrived, vec![card.clone()]);
        assert!(second.changed);
        assert_eq!(
            watch.snapshot().unwrap().fresh,
            vec!["/dev/mmcblk0p1".to_string()]
        );

        // Opened by the system on the way: the list changed, the card is still news.
        let mounted = Drive {
            mounted_at: Some("/run/media/intentic/CANON_DC".into()),
            ..card.clone()
        };
        let third = watch.take(vec![stick.clone(), mounted.clone()]);
        assert_eq!(
            (third.arrived.len(), third.left.len(), third.changed),
            (0, 0, true)
        );
        assert_eq!(
            watch.snapshot().unwrap().fresh,
            vec!["/dev/mmcblk0p1".to_string()]
        );

        // Pulled out: gone from the list and from what is fresh.
        let fourth = watch.take(vec![stick.clone()]);
        assert_eq!(fourth.left, vec!["/dev/mmcblk0p1".to_string()]);
        assert!(watch.snapshot().unwrap().fresh.is_empty());
    }

    #[test]
    fn another_stick_in_the_same_place_is_news_and_a_seen_one_is_not() {
        let stick = drive(
            "/dev/sda1",
            Some("KINGSTON"),
            Some("DataTraveler 3.0"),
            DriveKind::Usb,
        );
        let other = Drive {
            size: 4_026_531_840,
            model: Some("Flash Disk".into()),
            ..stick.clone()
        };
        let mut watch = Watch::default();
        watch.take(vec![]);
        assert_eq!(watch.take(vec![stick.clone()]).arrived, vec![stick.clone()]);
        let swapped = watch.take(vec![other.clone()]);
        assert_eq!(swapped.arrived, vec![other.clone()]);
        assert_eq!(swapped.left, vec!["/dev/sda1".to_string()]);
        assert_eq!(
            watch.snapshot().unwrap().fresh,
            vec!["/dev/sda1".to_string()]
        );
        assert!(watch.seen(&["/dev/sda1".to_string(), "/dev/sdz".to_string()]));
        assert!(!watch.seen(&["/dev/sda1".to_string()]));
        assert!(watch.snapshot().unwrap().fresh.is_empty());
    }

    #[test]
    fn a_drives_notification_names_it_in_the_readers_words_and_opens_drives() {
        let words = DriveWords::default();
        assert!(words.valid());
        let named = notice_for(
            &words,
            &drive(
                "/dev/sda1",
                Some("KINGSTON"),
                Some("DataTraveler"),
                DriveKind::Usb,
            ),
        );
        assert_eq!(named.title, "USB drive KINGSTON plugged in");
        assert_eq!(named.body.as_deref(), Some("Choose where it goes"));
        assert_eq!(named.key, "os-drive:/dev/sda1");
        assert_eq!(named.path.as_deref(), Some(crate::notice::DRIVES));
        assert_eq!(named.kind, NoticeKind::Asks);
        // No label: its model; neither (or only blanks): what it is.
        assert_eq!(
            notice_for(
                &words,
                &drive("/dev/sdc", Some("  "), Some("Flash Disk"), DriveKind::Usb)
            )
            .title,
            "USB drive Flash Disk plugged in"
        );
        assert_eq!(
            notice_for(
                &words,
                &drive("/dev/mmcblk0p1", None, None, DriveKind::Card)
            )
            .title,
            "Memory card put in"
        );
        assert_eq!(
            notice_for(
                &words,
                &drive("/dev/sdd1", Some("Backup"), None, DriveKind::Other)
            )
            .title,
            "Drive Backup plugged in"
        );
        // A label cannot break the line, nor run on.
        let long = notice_for(
            &words,
            &drive(
                "/dev/sda1",
                Some(&format!("A\u{7}B{}", "x".repeat(80))),
                None,
                DriveKind::Usb,
            ),
        );
        assert!(!long.title.chars().any(char::is_control));
        assert_eq!(
            drive_name(&drive(
                "/dev/sda1",
                Some(&"x".repeat(80)),
                None,
                DriveKind::Usb
            ))
            .unwrap()
            .len(),
            NAME_MAX
        );

        let german = DriveWords {
            usb_named: "USB-Stick {name} angeschlossen".into(),
            ..DriveWords::default()
        };
        assert!(german.valid());
        assert_eq!(
            notice_for(
                &german,
                &drive("/dev/sda1", Some("FOTOS"), None, DriveKind::Usb)
            )
            .title,
            "USB-Stick FOTOS angeschlossen"
        );
        for bad in [
            DriveWords {
                usb_named: "USB drive plugged in".into(),
                ..DriveWords::default()
            },
            DriveWords {
                body: String::new(),
                ..DriveWords::default()
            },
            DriveWords {
                card: "two\nlines".into(),
                ..DriveWords::default()
            },
            DriveWords {
                other: "x".repeat(WORDS_MAX + 1),
                ..DriveWords::default()
            },
        ] {
            assert!(!bad.valid(), "{bad:?}");
        }
    }

    #[test]
    fn a_copy_is_read_line_by_line_to_its_end() {
        let mut reading = ImportReading::default();
        assert_eq!(
            reading.hear(
                Stream::Stdout,
                r#"{"progress":{"bytes":61728394,"total":123456789}}"#
            ),
            Some(Progress {
                bytes: 61_728_394,
                total: 123_456_789,
            })
        );
        assert_eq!(reading.hear(Stream::Stderr, "copying 42 files"), None);
        assert_eq!(reading.hear(Stream::Stdout, "not json"), None);
        assert_eq!(
            reading.hear(
                Stream::Stdout,
                r#"{"device":"/dev/sda1","sandbox":"work","path":"/work/Imports/KINGSTON-2026-10-16","bytes":123456789,"files":42}"#
            ),
            None
        );
        let end = reading.end(
            "/dev/sda1".into(),
            "work".into(),
            Some(0),
            false,
            Some("/l".into()),
            None,
        );
        assert_eq!(end.outcome, "done");
        assert_eq!(end.reason, None);
        assert_eq!(
            end.copied,
            Some(Imported {
                device: "/dev/sda1".into(),
                sandbox: "work".into(),
                path: "/work/Imports/KINGSTON-2026-10-16".into(),
                bytes: 123_456_789,
                files: 42,
            })
        );
    }

    #[test]
    fn a_copy_that_would_not_fit_says_how_much_it_needs_and_copies_nothing() {
        let why = Some("it needs 12.4 GB and the sandbox has 3.1 GB free".to_string());
        let reading = ImportReading::default();
        let end = reading.end("/dev/sdb1".into(), "work".into(), Some(6), false, None, why);
        assert_eq!(end.outcome, "noRoom");
        assert_eq!(end.copied, None);
        assert_eq!(
            end.reason.as_deref(),
            Some("it needs 12.4 GB and the sandbox has 3.1 GB free")
        );
        let ended = |code: Option<i32>, timed_out: bool| {
            ImportReading::default()
                .end(
                    "/dev/sdb1".into(),
                    "work".into(),
                    code,
                    timed_out,
                    None,
                    None,
                )
                .outcome
        };
        assert_eq!(ended(None, false), "stopped");
        assert_eq!(ended(None, true), "failed");
        assert_eq!(ended(Some(0), true), "failed");
        assert_eq!(ended(Some(1), false), "failed");
        assert_eq!(ended(Some(3), false), "notOs");
    }

    #[test]
    fn the_windows_hear_a_copy_in_their_spelling() {
        assert_eq!(
            serde_json::to_value(Copying::Started {
                device: "/dev/sda1".into(),
                sandbox: "work".into(),
            })
            .unwrap(),
            json!({ "kind": "started", "device": "/dev/sda1", "sandbox": "work" })
        );
        assert_eq!(
            serde_json::to_value(Copying::Progress {
                device: "/dev/sda1".into(),
                sandbox: "work".into(),
                bytes: 1,
                total: 2,
            })
            .unwrap(),
            json!({ "kind": "progress", "device": "/dev/sda1", "sandbox": "work", "bytes": 1, "total": 2 })
        );
        let busy = import_refused("/dev/sda1".into(), "work".into());
        assert_eq!(
            serde_json::to_value(Copying::Exit(busy)).unwrap(),
            json!({
                "kind": "exit",
                "device": "/dev/sda1",
                "sandbox": "work",
                "outcome": "busy",
                "copied": null,
                "code": null,
                "timedOut": false,
                "reason": null,
                "log": null,
                "ran": false,
            })
        );
        assert_eq!(
            serde_json::to_value(DrivesSeen {
                drives: vec![drive("/dev/sda1", None, None, DriveKind::Card)],
                fresh: vec!["/dev/sda1".into()],
            })
            .unwrap()["drives"][0]["mountedAt"],
            Value::Null
        );
    }

    #[test]
    fn one_copy_at_a_time() {
        let first = claim_import().expect("nothing is copying yet");
        assert!(claim_import().is_none());
        drop(first);
        let second = claim_import().expect("the first gave its turn back");
        drop(second);
    }
}
