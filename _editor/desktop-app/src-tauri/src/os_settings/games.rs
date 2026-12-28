//! WHAT A GAME IN FRONT GETS (2026-12-28): `ic os games`, shaped as the contract's intentic-os-games.ts.

use serde::{Deserialize, Serialize};

use super::{
    answer, intentic_os, is_output_name, off_thread, owned, read, Answer, CHANGE_LIMIT, READ_LIMIT,
};
use crate::os;

const STATUS_ARGS: [&str; 4] = ["os", "games", "status", "--json"];

/// Whose window makes its sandbox come first.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ComesFirst {
    Off,
    Fullscreen,
    Front,
}

/// `available`: whether this computer, or that screen, has it at all.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Offered {
    pub available: bool,
    pub on: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GamesScreen {
    pub name: String,
    pub adaptive_sync: Offered,
    pub tearing: bool,
}

/// `ic os games status --json`, and what `ic os games set --json` says after a change.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Games {
    pub first: ComesFirst,
    pub full_power: Offered,
    pub nvidia_boost: Offered,
    pub relax_split_locks: bool,
    pub stop_hung: bool,
    pub hdmi_awake: bool,
    pub fast_bluetooth: bool,
    pub disable_ertm: bool,
    pub screens: Vec<GamesScreen>,
    pub sandbox: Option<String>,
}

impl Answer for Games {
    fn valid(&self) -> bool {
        self.screens
            .iter()
            .all(|screen| is_output_name(&screen.name))
    }
}

/// What to change; at least one. The last two are about `screen`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GamesChange {
    pub first: Option<ComesFirst>,
    pub full_power: Option<bool>,
    pub nvidia_boost: Option<bool>,
    pub relax_split_locks: Option<bool>,
    pub stop_hung: Option<bool>,
    pub hdmi_awake: Option<bool>,
    pub fast_bluetooth: Option<bool>,
    pub disable_ertm: Option<bool>,
    pub screen: Option<String>,
    pub adaptive_sync: Option<bool>,
    pub tearing: Option<bool>,
}

fn switch(flag: &str, on: Option<bool>) -> impl Iterator<Item = &str> {
    on.into_iter()
        .flat_map(move |on| [flag, if on { "on" } else { "off" }])
}

/// As the contract spells it (`icOsGamesSetArgs`). Pure.
fn set_args(change: &GamesChange) -> Result<Vec<String>, String> {
    let mut args = vec!["os", "games", "set"];
    if let Some(first) = change.first {
        args.extend([
            "--first",
            match first {
                ComesFirst::Off => "off",
                ComesFirst::Fullscreen => "fullscreen",
                ComesFirst::Front => "front",
            },
        ]);
    }
    let of_screen = change.adaptive_sync.is_some() || change.tearing.is_some();
    if change.screen.is_some() != of_screen {
        return Err("variable refresh and tearing are about one screen".into());
    }
    args.extend(switch("--full-power", change.full_power));
    args.extend(switch("--nvidia-boost", change.nvidia_boost));
    args.extend(switch("--relax-split-locks", change.relax_split_locks));
    args.extend(switch("--stop-hung", change.stop_hung));
    args.extend(switch("--hdmi-awake", change.hdmi_awake));
    args.extend(switch("--fast-bluetooth", change.fast_bluetooth));
    args.extend(switch("--disable-ertm", change.disable_ertm));
    if let Some(screen) = &change.screen {
        if !is_output_name(screen) {
            return Err(format!("{screen:?} is not a screen's name"));
        }
        args.extend(["--screen", screen]);
        args.extend(switch("--adaptive-sync", change.adaptive_sync));
        args.extend(switch("--tearing", change.tearing));
    }
    if args.len() == 3 {
        return Err("a change to what a game gets names at least one thing".into());
    }
    args.push("--json");
    Ok(owned(&args))
}

/// `ic os games status --json`. Null on a computer that is not Intentic OS, or is its server edition.
#[tauri::command]
pub async fn os_games_status() -> Result<Option<Games>, String> {
    if !os::is_intentic_os() {
        return Ok(None);
    }
    off_thread(|image| read(image, &STATUS_ARGS, READ_LIMIT, true)).await
}

/// `ic os games set … --json`: all of it after, or null where ic printed none this app can read.
#[tauri::command]
pub async fn os_games_set(change: GamesChange) -> Result<Option<Games>, String> {
    intentic_os()?;
    let args = set_args(&change)?;
    off_thread(move |image| Ok(answer(&super::change(image, &args, CHANGE_LIMIT)?.answer))).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_change_is_asked_as_the_contract_spells_it() {
        let asked = |change: serde_json::Value| {
            set_args(&serde_json::from_value(change).unwrap()).map(|args| args.join(" "))
        };
        assert_eq!(
            asked(serde_json::json!({ "first": "front", "fullPower": true, "nvidiaBoost": false }))
                .as_deref(),
            Ok("os games set --first front --full-power on --nvidia-boost off --json")
        );
        assert_eq!(
            asked(serde_json::json!({ "screen": "DP-1", "adaptiveSync": true, "tearing": false }))
                .as_deref(),
            Ok("os games set --screen DP-1 --adaptive-sync on --tearing off --json")
        );
        assert_eq!(
            asked(serde_json::json!({ "relaxSplitLocks": false, "stopHung": true })).as_deref(),
            Ok("os games set --relax-split-locks off --stop-hung on --json")
        );
        assert_eq!(
            asked(serde_json::json!({ "hdmiAwake": false, "fastBluetooth": true, "disableErtm": false })).as_deref(),
            Ok("os games set --hdmi-awake off --fast-bluetooth on --disable-ertm off --json")
        );
        for odd in [
            serde_json::json!({}),
            serde_json::json!({ "tearing": true }),
            serde_json::json!({ "screen": "DP-1" }),
            serde_json::json!({ "screen": "--json", "tearing": true }),
        ] {
            assert!(asked(odd.clone()).is_err(), "{odd}");
        }
    }
}
