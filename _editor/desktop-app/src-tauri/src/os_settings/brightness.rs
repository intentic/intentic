//! HOW BRIGHT A LAPTOP'S OWN SCREEN IS (2026-12-27): `ic os display brightness`, shaped as the contract's
//! intentic-os-brightness.ts. A screen on a cable has buttons of its own, and nothing here.

use serde::{Deserialize, Serialize};

use super::{answer, change, intentic_os, off_thread, read, Answer, CHANGE_LIMIT, READ_LIMIT};
use crate::os;

const STATUS_ARGS: [&str; 4] = ["os", "display", "brightness", "--json"];

/// The darkest that can still be seen, and the brightest.
fn is_level(percent: u8) -> bool {
    (1..=100).contains(&percent)
}

/// Both null where no screen has a light this computer can set.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Brightness {
    pub panel: Option<String>,
    pub percent: Option<u8>,
}

impl Answer for Brightness {
    fn valid(&self) -> bool {
        self.percent.is_none_or(is_level)
    }
}

/// The level in a line of `ic os watch --json`. Pure.
pub(crate) fn watched(part: &serde_json::Value) -> Option<u8> {
    part.as_u64()
        .and_then(|percent| u8::try_from(percent).ok())
        .filter(|percent| is_level(*percent))
}

fn set_args(percent: f64) -> Result<Vec<String>, String> {
    let rounded = percent.round();
    if !(1.0..=100.0).contains(&rounded) {
        return Err(format!("{percent} is not a brightness from 1 to 100"));
    }
    Ok(super::owned(&[
        "os",
        "display",
        "brightness",
        &(rounded as u8).to_string(),
        "--json",
    ]))
}

/// `ic os display brightness --json`. Null on a computer that is not Intentic OS, or is its server edition.
#[tauri::command]
pub async fn os_brightness_status() -> Result<Option<Brightness>, String> {
    if !os::is_intentic_os() {
        return Ok(None);
    }
    off_thread(|image| read(image, &STATUS_ARGS, READ_LIMIT, true)).await
}

/// `ic os display brightness <1-100> --json`: the level after, or null where ic printed none this app can read.
#[tauri::command]
pub async fn os_brightness_set(percent: f64) -> Result<Option<Brightness>, String> {
    intentic_os()?;
    let args = set_args(percent)?;
    off_thread(move |image| Ok(answer(&change(image, &args, CHANGE_LIMIT)?.answer))).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_level_is_spelled_as_the_contract_spells_it_and_never_goes_out() {
        assert_eq!(
            set_args(40.4).unwrap(),
            ["os", "display", "brightness", "40", "--json"]
        );
        for out in [0.0, 0.4, -3.0, 101.0, f64::NAN] {
            assert!(set_args(out).is_err(), "{out}");
        }
        assert_eq!(watched(&serde_json::json!(59)), Some(59));
        for odd in [
            serde_json::json!(0),
            serde_json::json!(null),
            serde_json::json!("9"),
        ] {
            assert_eq!(watched(&odd), None);
        }
    }

    #[test]
    fn a_computer_with_screens_on_a_cable_only_has_no_level() {
        assert_eq!(
            answer::<Brightness>(r#"{"panel":null,"percent":null}"#),
            Some(Brightness {
                panel: None,
                percent: None
            })
        );
        assert_eq!(
            answer::<Brightness>(r#"{"panel":"eDP-1","percent":0}"#),
            None
        );
    }
}
