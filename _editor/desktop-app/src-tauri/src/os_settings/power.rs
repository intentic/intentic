//! WHEN THIS COMPUTER'S SCREEN RESTS, AND ITS SLEEP: `ic os power`. The battery beside them is the bar's
//! ([`super::PowerStatus`], shell/status.rs).

use serde::{Deserialize, Serialize};

use super::{answer, change, intentic_os, off_thread, read, Answer, CHANGE_LIMIT, READ_LIMIT};
use crate::os;

const STATE_ARGS: [&str; 4] = ["os", "power", "state", "--json"];

/// The longest the screen may be told to wait for somebody, in minutes (`INTENTIC_OS_LONGEST_DARK_AFTER`).
const LONGEST_DARK_AFTER: u16 = 240;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Screen {
    On,
    Dark,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Lid {
    Open,
    Closed,
}

/// What closing the lid does: the screen goes dark and everything goes on, or the machine sleeps.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LidClosed {
    Rest,
    Sleep,
}

/// What a machine told to sleep is awake for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Holding {
    Update,
    Due,
    Work,
    Woken,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Sleeping {
    pub since: u64,
    pub holding: Option<Holding>,
}

/// `ic os power state --json`, and what `ic os power set --json` says after a change.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PowerState {
    pub screen: Option<Screen>,
    pub locked: bool,
    pub dark_after_minutes: Option<u16>,
    pub lid: Option<Lid>,
    pub when_lid_closed: LidClosed,
    pub on_battery: bool,
    pub can_sleep: bool,
    pub sleeping: Option<Sleeping>,
    pub next_wake_at: Option<u64>,
}

impl Answer for PowerState {
    fn valid(&self) -> bool {
        self.dark_after_minutes.is_none_or(waits)
    }
}

fn waits(minutes: u16) -> bool {
    (1..=LONGEST_DARK_AFTER).contains(&minutes)
}

/// The change to make: how long the screen waits (0 for ever), what the lid does, or both (`icOsPowerSetArgs`). Pure.
fn set_args(dark_after: Option<u16>, lid_closed: Option<LidClosed>) -> Result<Vec<String>, String> {
    let mut args = vec!["os", "power", "set"];
    let minutes = match dark_after {
        Some(0) => Some("never".to_string()),
        Some(minutes) if waits(minutes) => Some(minutes.to_string()),
        Some(_) => {
            return Err(format!(
                "Choose between 1 and {LONGEST_DARK_AFTER} minutes, or never."
            ))
        }
        None => None,
    };
    if let Some(minutes) = &minutes {
        args.extend(["--dark-after", minutes]);
    }
    if let Some(does) = lid_closed {
        args.extend([
            "--lid-closed",
            match does {
                LidClosed::Rest => "rest",
                LidClosed::Sleep => "sleep",
            },
        ]);
    }
    if args.len() == 3 {
        return Err(
            "a power change names when the screen goes dark, what the lid does, or both".into(),
        );
    }
    args.push("--json");
    Ok(args.into_iter().map(str::to_string).collect())
}

/// `ic os power state --json`. Null on a computer that is not Intentic OS.
#[tauri::command]
pub async fn os_power_state() -> Result<Option<PowerState>, String> {
    if !os::is_intentic_os() {
        return Ok(None);
    }
    off_thread(|image| read(image, &STATE_ARGS, READ_LIMIT, false)).await
}

/// `ic os power set [--dark-after N|never] [--lid-closed rest|sleep] --json`: the state after, or null where ic printed none
/// this app can read. `dark_after` 0 is never.
#[tauri::command]
pub async fn os_power_set(
    dark_after: Option<u16>,
    lid_closed: Option<LidClosed>,
) -> Result<Option<PowerState>, String> {
    intentic_os()?;
    let args = set_args(dark_after, lid_closed)?;
    off_thread(move |image| Ok(answer(&change(image, &args, CHANGE_LIMIT)?.answer))).await
}

/// `ic os power rest`: the screen dark, locked first where it has a PIN. Everything else goes on.
#[tauri::command]
pub async fn os_power_rest() -> Result<(), String> {
    intentic_os()?;
    off_thread(|image| change(image, &["os", "power", "rest"], CHANGE_LIMIT).map(drop)).await
}

/// `ic os power sleep`: the hardware stops at once, and every sandbox with it.
#[tauri::command]
pub async fn os_power_sleep() -> Result<(), String> {
    intentic_os()?;
    off_thread(|image| change(image, &["os", "power", "sleep"], CHANGE_LIMIT).map(drop)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_change_is_asked_as_the_contract_spells_it() {
        let asked = |dark, lid| set_args(dark, lid).map(|args| args.join(" "));
        assert_eq!(
            asked(Some(10), None).as_deref(),
            Ok("os power set --dark-after 10 --json")
        );
        assert_eq!(
            asked(Some(0), Some(LidClosed::Sleep)).as_deref(),
            Ok("os power set --dark-after never --lid-closed sleep --json")
        );
        assert_eq!(
            asked(None, Some(LidClosed::Rest)).as_deref(),
            Ok("os power set --lid-closed rest --json")
        );
        assert!(asked(None, None).is_err() && asked(Some(241), None).is_err());
    }
}
