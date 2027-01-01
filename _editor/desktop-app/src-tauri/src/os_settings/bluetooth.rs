//! BLUETOOTH (2026-12-27): `ic os bluetooth`, shaped as the contract's intentic-os-bluetooth.ts: on or off, what this
//! computer is paired with, what is near, and pairing.
//!
//! LOOKING for devices takes the radio from whatever is connected and shows this computer about, so it lasts as long as a
//! page asks and no longer ([`os_bluetooth_look`], looking.rs).
//!
//! PAIRING is a talk of a few turns: [`os_bluetooth_pair`] answers what the person has to do (type a code, compare two),
//! [`os_bluetooth_pair_next`] goes on from there, and the last answer is the device. One at a time.

use std::sync::mpsc::Receiver;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use super::looking::Looking;
use super::talk::Talk;
use super::{change, intentic_os, off_thread, percent, read, Answer, CHANGE_LIMIT, READ_LIMIT};
use crate::os::{self, Image};

const STATUS_ARGS: [&str; 4] = ["os", "bluetooth", "status", "--json"];
const LOOK_ARGS: [&str; 5] = ["os", "bluetooth", "scan", "--follow", "--json"];

/// A device may be asleep, or at the edge of reach.
const REACH_LIMIT: Duration = Duration::from_secs(60);

/// What a device is, as it says itself.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Keyboard,
    Mouse,
    Tablet,
    Controller,
    Headphones,
    Speaker,
    Phone,
    Computer,
    Screen,
    #[serde(other)]
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    pub address: String,
    pub name: String,
    pub kind: Kind,
    pub paired: bool,
    pub connected: bool,
    pub battery: Option<u8>,
}

/// `ic os bluetooth status --json`, and each line of `scan --follow --json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bluetooth {
    pub adapter: bool,
    pub enabled: bool,
    pub devices: Vec<Device>,
}

impl Answer for Bluetooth {
    fn valid(&self) -> bool {
        self.devices
            .iter()
            .all(|device| is_address(&device.address) && device.battery.is_none_or(percent))
    }
}

/// What is connected, as the bar shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Connected {
    pub name: String,
    pub kind: Kind,
    pub battery: Option<u8>,
}

/// Bluetooth in a line of `ic os watch --json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BarBluetooth {
    pub enabled: bool,
    pub connected: Vec<Connected>,
}

impl Answer for BarBluetooth {
    fn valid(&self) -> bool {
        self.connected
            .iter()
            .all(|device| device.battery.is_none_or(percent))
    }
}

/// A device's address, `AC:DE:48:00:11:22`. Pure.
pub fn is_address(text: &str) -> bool {
    text.len() == 17
        && text.bytes().enumerate().all(|(at, byte)| {
            if at % 3 == 2 {
                byte == b':'
            } else {
                byte.is_ascii_digit() || (b'A'..=b'F').contains(&byte)
            }
        })
}

fn device_args(verb: &str, address: &str, json: bool) -> Result<Vec<String>, String> {
    if !is_address(address) {
        return Err(format!("{address:?} is not a Bluetooth address"));
    }
    let mut args = super::owned(&["os", "bluetooth", verb, address]);
    if json {
        args.push("--json".into());
    }
    Ok(args)
}

/// `ic os bluetooth status --json`. Null on a computer that is not Intentic OS, or is its server edition.
#[tauri::command]
pub async fn os_bluetooth_status() -> Result<Option<Bluetooth>, String> {
    if !os::is_intentic_os() {
        return Ok(None);
    }
    off_thread(|image| read(image, &STATUS_ARGS, READ_LIMIT, true)).await
}

/// `ic os bluetooth on|off`.
#[tauri::command]
pub async fn os_bluetooth_switch(on: bool) -> Result<(), String> {
    intentic_os()?;
    let args = ["os", "bluetooth", if on { "on" } else { "off" }];
    off_thread(move |image| change(image, &args, CHANGE_LIMIT).map(drop)).await
}

async fn change_device(verb: &str, address: &str) -> Result<(), String> {
    intentic_os()?;
    let args = device_args(verb, address, false)?;
    off_thread(move |image| change(image, &args, REACH_LIMIT).map(drop)).await
}

#[tauri::command]
pub async fn os_bluetooth_connect(address: String) -> Result<(), String> {
    change_device("connect", &address).await
}

#[tauri::command]
pub async fn os_bluetooth_disconnect(address: String) -> Result<(), String> {
    change_device("disconnect", &address).await
}

#[tauri::command]
pub async fn os_bluetooth_forget(address: String) -> Result<(), String> {
    change_device("forget", &address).await
}

/* LOOKING FOR DEVICES. */

/// What is near, as a page is told it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Near {
    /// Which list this is, for the page to ask for a later one.
    pub turn: u32,
    pub bluetooth: Option<Bluetooth>,
    /// False once ic has looked for as long as it does: a person can look again.
    pub looking: bool,
}

static LOOKING: Looking<Bluetooth> = Looking::new("ic os bluetooth scan");

/// What is near: at once for a page that has no list yet, else when it is not the one of turn `seen`. The first ask starts
/// the looking.
#[tauri::command]
pub async fn os_bluetooth_look(seen: Option<u32>) -> Result<Near, String> {
    intentic_os()?;
    let near =
        off_thread(move |image| LOOKING.ask(seen, || os::ic_os_command(image, &LOOK_ARGS))).await?;
    Ok(Near {
        turn: near.turn,
        bluetooth: near.list,
        looking: near.looking,
    })
}

/// The person has looked enough.
#[tauri::command]
pub async fn os_bluetooth_look_end() -> Result<(), String> {
    LOOKING.stop();
    Ok(())
}

/* PAIRING. */

/// One turn of a pairing: what the person has to do, or the device it ended with.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Pairing {
    Ask { ask: Ask, code: String },
    Paired { device: Device },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Ask {
    /// Type `code` on the device.
    Type,
    /// Say whether the device shows `code` too.
    Compare,
}

/// The pairing under way: ic, held apart from its lines so that it can be stopped while they are waited for.
struct Pair {
    address: String,
    talk: Talk,
}

static PAIR: Mutex<Option<Pair>> = Mutex::new(None);
static TURNS: Mutex<Option<Receiver<String>>> = Mutex::new(None);

fn pair_held() -> MutexGuard<'static, Option<Pair>> {
    PAIR.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Ends the pairing under way, if any: ic is told `no`, and what it says to that is nobody's news.
fn stop_pairing() {
    let Some(mut pair) = pair_held().take() else {
        return;
    };
    pair.talk.says("no");
    std::thread::spawn(move || {
        let _ = pair.talk.end("ic os bluetooth pair");
    });
}

/// The next turn. BLOCKING: as long as the person takes.
fn next_turn(address: &str) -> Result<Pairing, String> {
    let mut turns = TURNS.lock().unwrap_or_else(PoisonError::into_inner);
    let Some(lines) = turns.as_ref() else {
        return Err("Nothing is being paired.".into());
    };
    // A line this app does not know is none of the person's.
    let turn = lines
        .iter()
        .find_map(|line| serde_json::from_str::<Pairing>(&line).ok());
    if let Some(turn @ Pairing::Ask { .. }) = turn {
        return Ok(turn);
    }
    *turns = None;
    drop(turns);
    let mine = {
        let mut pair = pair_held();
        if pair.as_ref().is_some_and(|pair| pair.address == address) {
            pair.take()
        } else {
            None
        }
    };
    let ended = match mine {
        Some(pair) => pair.talk.end("ic os bluetooth pair"),
        None => Err("Stopped.".into()),
    };
    match (turn, ended) {
        (Some(paired), _) => Ok(paired),
        (None, Err(why)) => Err(why),
        (None, Ok(())) => Err("ic os bluetooth pair said nothing this app can read".into()),
    }
}

fn start_pairing(image: &Image, address: &str) -> Result<(), String> {
    let args = device_args("pair", address, true)?;
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    stop_pairing();
    // The last one's lines have ended by now, or do as its ic goes.
    let mut turns = TURNS.lock().unwrap_or_else(PoisonError::into_inner);
    let (talk, lines) = Talk::start(os::ic_os_command(image, &args)?)?;
    *pair_held() = Some(Pair {
        address: address.to_string(),
        talk,
    });
    *turns = Some(lines);
    Ok(())
}

/// `ic os bluetooth pair <address> --json`: its first turn. One already under way gives way.
#[tauri::command]
pub async fn os_bluetooth_pair(address: String) -> Result<Pairing, String> {
    intentic_os()?;
    off_thread(move |image| {
        start_pairing(image, &address)?;
        next_turn(&address)
    })
    .await
}

/// What comes after a turn that asked: `same` answers a comparison; a code to type wants no answer.
#[tauri::command]
pub async fn os_bluetooth_pair_next(
    address: String,
    same: Option<bool>,
) -> Result<Pairing, String> {
    intentic_os()?;
    if let (Some(same), Some(pair)) = (same, pair_held().as_mut()) {
        if pair.address == address {
            pair.talk.says(if same { "yes" } else { "no" });
        }
    }
    off_thread(move |_| next_turn(&address)).await
}

#[tauri::command]
pub async fn os_bluetooth_pair_stop() -> Result<(), String> {
    stop_pairing();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_verb_takes_an_address_and_nothing_that_reads_as_a_flag() {
        assert_eq!(
            device_args("pair", "AC:DE:48:00:11:22", true).unwrap(),
            ["os", "bluetooth", "pair", "AC:DE:48:00:11:22", "--json"]
        );
        for odd in [
            "",
            "--json",
            "ac:de:48:00:11:22",
            "AC-DE-48-00-11-22",
            "AC:DE:48:00:11:22 ",
        ] {
            assert!(device_args("connect", odd, false).is_err(), "{odd:?}");
        }
    }

    /// Every example of the contract's golden, read and said again.
    #[test]
    fn what_ic_says_is_what_the_page_is_told() {
        let golden: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../../_shared/sandbox-contract/golden/intentic-os.json"
        ))
        .unwrap();
        let every = |key: &str| golden[key].as_array().unwrap().clone();
        for example in every("bluetooth") {
            let read = super::super::answer::<Bluetooth>(&example.to_string()).unwrap();
            assert_eq!(serde_json::to_value(read).unwrap(), example);
        }
        for example in every("bluetoothPairing") {
            let read: Pairing = serde_json::from_value(example.clone()).unwrap();
            assert_eq!(serde_json::to_value(read).unwrap(), example);
        }
        for example in every("barBluetooth") {
            let read: BarBluetooth = super::super::watched(&example).unwrap();
            assert_eq!(serde_json::to_value(read).unwrap(), example);
        }
        // A kind a newer ic knows.
        assert_eq!(
            serde_json::from_str::<Kind>(r#""watch""#).unwrap(),
            Kind::Other
        );
    }
}
