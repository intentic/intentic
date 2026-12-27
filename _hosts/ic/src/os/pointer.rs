use std::path::PathBuf;

use serde_json::{json, Value};

use super::sway;
use super::Paths;
use crate::util::{bail, Result};

/* `ic os pointer`: HOW THE TOUCHPAD AND THE MOUSE MOVE THE POINTER (2026-12-22). libinput drives both, and the screen's
sway sets it through `input type:touchpad` and `input type:pointer` (a mouse, a trackball, a pointing stick). What is
chosen here is written to /etc/intentic/sway.d/45-pointer.conf, so it holds at the next start, and applied to the running
session through the same lines. `status` reads the devices plugged in now, as sway reports them, so what a person never
chose reads as what the device does, and a machine with no touchpad has nothing to show for one. Desktop edition only
(sway.rs).

libinput's speed runs from -1 to 1 around the device's own; here it is -100 to 100. */

/// The file the choices are kept in.
pub fn config_path(paths: &Paths) -> PathBuf {
    sway::settings_dir(paths).join("45-pointer.conf")
}

/// One kind of pointing device, as a person names it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, clap::ValueEnum)]
pub enum Device {
    Touchpad,
    Mouse,
}

impl Device {
    /// The type sway knows it by (`type:touchpad`, `type:pointer`).
    fn sway_type(self) -> &'static str {
        match self {
            Device::Touchpad => "touchpad",
            Device::Mouse => "pointer",
        }
    }

    fn said(self) -> &'static str {
        match self {
            Device::Touchpad => "touchpad",
            Device::Mouse => "mouse",
        }
    }
}

/// What a person chose for one device: only what was chosen, the rest left as the device has it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Choice {
    /// A tap on the touchpad clicks. A mouse has no tap.
    pub tap: Option<bool>,
    /// The page follows the fingers, rather than the wheel.
    pub natural_scroll: Option<bool>,
    /// -100 to 100, 0 the device's own.
    pub speed: Option<i8>,
    /// A quick move carries the pointer further than a slow one over the same distance. Off, only the distance counts, as
    /// on Windows with "Enhance pointer precision" off. A mouse only.
    pub acceleration: Option<bool>,
}

impl Choice {
    fn is_empty(self) -> bool {
        self == Choice::default()
    }

    /// `self` with what `newer` chose over it. Pure.
    fn with(self, newer: Choice) -> Choice {
        Choice {
            tap: newer.tap.or(self.tap),
            natural_scroll: newer.natural_scroll.or(self.natural_scroll),
            speed: newer.speed.or(self.speed),
            acceleration: newer.acceleration.or(self.acceleration),
        }
    }

    /// Its sway settings, one `name value` each. Pure.
    fn settings(self) -> Vec<String> {
        let switch = |on: bool| if on { "enabled" } else { "disabled" };
        [
            self.tap.map(|on| format!("tap {}", switch(on))),
            self.natural_scroll
                .map(|on| format!("natural_scroll {}", switch(on))),
            self.speed
                .map(|speed| format!("pointer_accel {:.2}", f64::from(speed) / 100.0)),
            self.acceleration
                .map(|on| format!("accel_profile {}", if on { "adaptive" } else { "flat" })),
        ]
        .into_iter()
        .flatten()
        .collect()
    }
}

/// The choices for both devices.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Choices {
    pub touchpad: Choice,
    pub mouse: Choice,
}

impl Choices {
    fn of_mut(&mut self, device: Device) -> &mut Choice {
        match device {
            Device::Touchpad => &mut self.touchpad,
            Device::Mouse => &mut self.mouse,
        }
    }
}

/// libinput's -1 to 1 as a person's -100 to 100. Pure.
fn percent(speed: f64) -> i8 {
    (speed * 100.0).round().clamp(-100.0, 100.0) as i8
}

/// What the settings file holds: each `input type:…` block's settings, as [`config_for`] writes them. Pure.
pub fn chosen(config: &str) -> Choices {
    let mut choices = Choices::default();
    let mut device = None;
    for line in config.lines() {
        let words: Vec<&str> = line.split_whitespace().collect();
        match words.as_slice() {
            ["input", "type:touchpad", "{"] => device = Some(Device::Touchpad),
            ["input", "type:pointer", "{"] => device = Some(Device::Mouse),
            ["}"] => device = None,
            [name, value] => {
                let Some(device) = device else { continue };
                let choice = choices.of_mut(device);
                match *name {
                    "tap" => choice.tap = Some(*value == "enabled"),
                    "natural_scroll" => choice.natural_scroll = Some(*value == "enabled"),
                    "pointer_accel" => choice.speed = value.parse().ok().map(percent),
                    "accel_profile" => choice.acceleration = Some(*value != "flat"),
                    _ => {}
                }
            }
            _ => {}
        }
    }
    choices
}

/// The settings file for the choices. Pure.
pub fn config_for(choices: Choices) -> String {
    let mut text = String::from(
        "# Written by `ic os pointer set` (System settings, Keyboard and pointer): the touchpad and the mouse.\n# Changed from there; a hand edit is replaced the next time one is set.\n",
    );
    for (device, choice) in [
        (Device::Touchpad, choices.touchpad),
        (Device::Mouse, choices.mouse),
    ] {
        if choice.is_empty() {
            continue;
        }
        text.push_str(&format!("input type:{} {{\n", device.sway_type()));
        for setting in choice.settings() {
            text.push_str(&format!("    {setting}\n"));
        }
        text.push_str("}\n");
    }
    text
}

/// The sway commands that change the running session's devices of this kind. Pure.
pub fn live_commands(device: Device, change: Choice) -> Vec<String> {
    change
        .settings()
        .into_iter()
        .map(|setting| format!("input type:{} {setting}", device.sway_type()))
        .collect()
}

/// The first plugged-in device of a kind, in what `swaymsg -t get_inputs` says: only one libinput drives, so a virtual
/// pointer (the machine agent's, a remote viewer's) is not taken for a mouse. Pure.
fn plugged(inputs: &Value, device: Device) -> Option<&Value> {
    inputs
        .as_array()?
        .iter()
        .find(|input| {
            input["type"] == device.sway_type() && input["libinput"]["accel_speed"].is_number()
        })
        .map(|input| &input["libinput"])
}

/// `ic os pointer status --json`. Pure.
pub fn status_value(inputs: &Value, high_visibility: bool) -> Value {
    let speed = |device: &Value| percent(device["accel_speed"].as_f64().unwrap_or(0.0));
    let natural = |device: &Value| device["natural_scroll"] == "enabled";
    json!({
        "highVisibility": high_visibility,
        "touchpad": plugged(inputs, Device::Touchpad).map(|device| json!({
            "tap": device["tap"] == "enabled",
            "naturalScroll": natural(device),
            "speed": speed(device),
        })),
        "mouse": plugged(inputs, Device::Mouse).map(|device| json!({
            "naturalScroll": natural(device),
            "speed": speed(device),
            "acceleration": device["accel_profile"] != "flat",
        })),
    })
}

fn cursor_path() -> PathBuf {
    sway::settings_dir(&Paths::here()).join("46-cursor.conf")
}

fn theme(on: bool) -> &'static str {
    if on {
        "Intentic-Beacon"
    } else {
        "Intentic-Petal"
    }
}

fn cursor_command(on: bool) -> String {
    format!("seat * xcursor_theme {} 32", theme(on))
}

fn read_status() -> Result<Value> {
    let cursor = std::fs::read_to_string(cursor_path()).unwrap_or_default();
    Ok(status_value(
        &sway::get(&sway::require_socket()?, "get_inputs")?,
        cursor.trim() == cursor_command(true),
    ))
}

fn show(status: &Value) {
    crate::ui::done(&format!(
        "Pointer: {}.",
        theme(status["highVisibility"] == true)
    ));
    for device in [Device::Touchpad, Device::Mouse] {
        let read = &status[device.said()];
        if read.is_null() {
            crate::ui::quiet(&format!("No {} is plugged in.", device.said()));
            continue;
        }
        let mut says = vec![format!("speed {}", read["speed"])];
        if read["naturalScroll"] == true {
            says.push("natural scrolling".into());
        }
        if read["tap"] == true {
            says.push("tap to click".into());
        }
        if read["acceleration"] == false {
            says.push("no acceleration".into());
        }
        crate::ui::done(&format!("The {}: {}.", device.said(), says.join(", ")));
    }
}

/// `ic os pointer status [--json]`.
pub fn status(json: bool) -> Result<()> {
    if json {
        crate::ui::send_human_to_stderr();
    }
    sway::require_screen()?;
    let status = read_status()?;
    if json {
        super::emit_json(&status);
    } else {
        show(&status);
    }
    Ok(())
}

/// The shape is shared by every pointing device, even one plugged in later.
pub fn high_visibility(on: bool, json: bool) -> Result<()> {
    if json {
        crate::ui::send_human_to_stderr();
    }
    sway::require_screen()?;
    let command = cursor_command(on);
    sway::command(
        &sway::require_socket()?,
        &[
            command.clone(),
            format!("exec /usr/lib/os/desktop/cursor-gtk {}", theme(on)),
        ],
    )?;
    super::write_atomic(&cursor_path(), format!("{command}\n").as_bytes())?;
    status(json)
}

/// `ic os pointer set touchpad|mouse [--tap on|off] [--natural-scroll on|off] [--speed N] [--acceleration on|off]
/// [--json]`: applied to the running session first, so a refusal is said and nothing is kept, then written over what was
/// chosen before.
pub fn set(device: Device, change: Choice, json: bool) -> Result<()> {
    if json {
        crate::ui::send_human_to_stderr();
    }
    sway::require_screen()?;
    if change.is_empty() {
        bail!("Say what to change: --tap on|off, --natural-scroll on|off, --speed -100 to 100 or --acceleration on|off.");
    }
    if device == Device::Mouse && change.tap.is_some() {
        bail!("A mouse has no tap to click with; only a touchpad does.");
    }
    if device == Device::Touchpad && change.acceleration.is_some() {
        bail!("Only a mouse's acceleration can be switched; a touchpad keeps its own.");
    }
    let socket = sway::require_socket()?;
    let inputs = sway::get(&socket, "get_inputs")?;
    if plugged(&inputs, device).is_none() {
        bail!("This machine has no {} plugged in.", device.said());
    }
    sway::command(&socket, &live_commands(device, change))?;
    let path = config_path(&Paths::here());
    let mut choices = std::fs::read_to_string(&path)
        .map(|config| chosen(&config))
        .unwrap_or_default();
    let kept = choices.of_mut(device);
    *kept = kept.with(change);
    super::write_atomic(&path, config_for(choices).as_bytes())?;
    let status = read_status()?;
    if json {
        super::emit_json(&status);
    } else {
        show(&status);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn golden() -> Value {
        serde_json::from_str(include_str!(
            "../../../../_shared/sandbox-contract/golden/intentic-os.json"
        ))
        .expect("the golden file is JSON")
    }

    /// `swaymsg -r -t get_inputs`, cut to the fields read here and spelled as sway 1.11's ipc-json.c writes them
    /// (describe_libinput_device): a laptop's touchpad, a USB mouse, its keyboard, and a virtual pointer, which
    /// libinput does not drive.
    fn inputs() -> Value {
        json!([
            { "identifier": "0:0:wlr_virtual_pointer_v1", "name": "wlr_virtual_pointer_v1", "type": "pointer" },
            {
                "identifier": "1739:52710:Synaptics_Touchpad", "name": "Synaptics Touchpad", "type": "touchpad",
                "libinput": { "send_events": "enabled", "tap": "enabled", "tap_button_map": "lrm", "accel_speed": 0.25,
                    "accel_profile": "adaptive", "natural_scroll": "enabled", "left_handed": "disabled",
                    "click_method": "button_areas", "scroll_method": "two_finger", "dwt": "enabled" }
            },
            {
                "identifier": "1133:49271:Logitech_USB_Mouse", "name": "Logitech USB Mouse", "type": "pointer",
                "libinput": { "send_events": "enabled", "accel_speed": 0.0, "accel_profile": "adaptive",
                    "natural_scroll": "disabled", "left_handed": "disabled", "scroll_method": "none" }
            },
            { "identifier": "1:1:AT_Translated_Set_2_keyboard", "type": "keyboard", "libinput": { "send_events": "enabled" } }
        ])
    }

    #[test]
    fn every_status_the_contract_shows_is_what_the_mapping_makes() {
        let golden = golden();
        let statuses = golden["pointerStatus"].as_array().expect("examples");
        assert_eq!(status_value(&inputs(), false), statuses[0]);
        let mut desktop = inputs();
        desktop.as_array_mut().unwrap().remove(1);
        desktop[1]["libinput"]["accel_speed"] = json!(-0.4);
        desktop[1]["libinput"]["accel_profile"] = json!("flat");
        assert_eq!(status_value(&desktop, true), statuses[1]);
        // A headless box, a virtual pointer its only one.
        assert_eq!(status_value(&json!([inputs()[0]]), false), statuses[2]);
    }

    #[test]
    fn a_choice_is_kept_beside_the_ones_before_it_and_read_back() {
        let mut choices = Choices::default();
        assert_eq!(chosen(&config_for(choices)), choices);
        choices.touchpad = choices.touchpad.with(Choice {
            tap: Some(true),
            speed: Some(-35),
            ..Choice::default()
        });
        choices.mouse.natural_scroll = Some(false);
        choices.mouse.acceleration = Some(false);
        let written = config_for(choices);
        assert_eq!(
            written
                .lines()
                .filter(|line| !line.starts_with('#'))
                .collect::<Vec<_>>(),
            vec![
                "input type:touchpad {",
                "    tap enabled",
                "    pointer_accel -0.35",
                "}",
                "input type:pointer {",
                "    natural_scroll disabled",
                "    accel_profile flat",
                "}"
            ]
        );
        assert_eq!(chosen(&written), choices);
        let later = choices.touchpad.with(Choice {
            natural_scroll: Some(true),
            speed: Some(10),
            ..Choice::default()
        });
        assert_eq!(
            later,
            Choice {
                tap: Some(true),
                natural_scroll: Some(true),
                speed: Some(10),
                ..Choice::default()
            }
        );
    }

    #[test]
    fn a_change_is_one_command_each_for_that_kind_of_device_alone() {
        assert_eq!(
            live_commands(
                Device::Touchpad,
                Choice {
                    tap: Some(false),
                    natural_scroll: Some(true),
                    speed: Some(100),
                    ..Choice::default()
                }
            ),
            vec![
                "input type:touchpad tap disabled",
                "input type:touchpad natural_scroll enabled",
                "input type:touchpad pointer_accel 1.00"
            ]
        );
        assert_eq!(
            live_commands(
                Device::Mouse,
                Choice {
                    speed: Some(-7),
                    ..Choice::default()
                }
            ),
            vec!["input type:pointer pointer_accel -0.07"]
        );
        assert_eq!(
            live_commands(
                Device::Mouse,
                Choice {
                    acceleration: Some(true),
                    ..Choice::default()
                }
            ),
            vec!["input type:pointer accel_profile adaptive"]
        );
        assert!(live_commands(Device::Mouse, Choice::default()).is_empty());
    }

    #[test]
    fn every_speed_survives_the_file() {
        for speed in -100..=100 {
            let choices = Choices {
                mouse: Choice {
                    speed: Some(speed),
                    ..Choice::default()
                },
                ..Choices::default()
            };
            assert_eq!(chosen(&config_for(choices)), choices, "{speed}");
        }
    }
}
