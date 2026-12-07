use std::path::Path;

use serde_json::{json, Value};

use super::Paths;
use crate::util::Result;

/* `ic os power`: WHETHER THIS MACHINE RUNS ON A BATTERY, HOW FULL IT IS AND WHETHER IT CHARGES. The kernel says it in
sysfs, one folder per power supply under `/sys/class/power_supply/` (a laptop's `BAT0`, its charger `AC`, a wireless
mouse's `hidpp_battery_0`), each with one value per file. The pure function below reads what those folders hold; nothing
else on the machine is asked, so the verb needs no service, no session and no root.

A supply is the machine's battery when its `type` is `Battery`, except a device's own (`scope` `Device`: a mouse, a
keyboard, a headset) and an empty bay (`present` `0`). With more than one (a laptop with a second battery) the percent is
their average and the machine charges unless one of them is discharging. */

/// One folder of `/sys/class/power_supply/`, as the files in it read, trimmed; a file that is not there is None.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Supply {
    pub kind: Option<String>,
    pub scope: Option<String>,
    pub present: Option<String>,
    pub capacity: Option<String>,
    pub status: Option<String>,
}

/// What a battery's `status` says of charging: Charging and Full are on the wire, Discharging and Not charging (held at
/// a charge limit, or the charger cannot keep up) are not, and Unknown or anything else says nothing. Pure.
fn charging_of(status: &str) -> Option<bool> {
    match status {
        "Charging" | "Full" => Some(true),
        "Discharging" | "Not charging" => Some(false),
        _ => None,
    }
}

/// Whether a supply is this machine's own battery. Pure.
fn is_battery(supply: &Supply) -> bool {
    supply.kind.as_deref() == Some("Battery")
        && supply.scope.as_deref() != Some("Device")
        && supply.present.as_deref() != Some("0")
}

/// `ic os power status --json`: `{battery, percent, charging}`. No battery reads `{false, null, null}`; a battery that
/// does not say how full it is, or whether it charges, reads null for that. Pure.
pub fn status_value(supplies: &[Supply]) -> Value {
    let batteries: Vec<&Supply> = supplies.iter().filter(|s| is_battery(s)).collect();
    if batteries.is_empty() {
        return json!({ "battery": false, "percent": null, "charging": null });
    }
    let levels: Vec<u64> = batteries
        .iter()
        .filter_map(|battery| battery.capacity.as_deref()?.parse::<u64>().ok())
        .map(|level| level.min(100))
        .collect();
    let percent = (!levels.is_empty()).then(|| {
        let sum: u64 = levels.iter().sum();
        let count = levels.len() as u64;
        (sum + count / 2) / count
    });
    let said: Vec<bool> = batteries
        .iter()
        .filter_map(|battery| charging_of(battery.status.as_deref()?))
        .collect();
    // One battery running down means the machine is on battery, whatever the other says.
    let discharging = batteries
        .iter()
        .any(|battery| battery.status.as_deref() == Some("Discharging"));
    let charging = if discharging {
        Some(false)
    } else if said.iter().any(|charging| *charging) {
        Some(true)
    } else {
        said.first().copied()
    };
    json!({ "battery": true, "percent": percent, "charging": charging })
}

fn file(folder: &Path, name: &str) -> Option<String> {
    std::fs::read_to_string(folder.join(name))
        .ok()
        .map(|text| text.trim().to_string())
}

/// Every supply under `/sys/class/power_supply/`, by folder name. None at all where the folder is missing or unreadable
/// (a container, a machine with no supplies): that is a machine with no battery.
fn read_supplies(paths: &Paths) -> Vec<Supply> {
    let Ok(entries) = std::fs::read_dir(paths.power_supplies()) else {
        return Vec::new();
    };
    let mut folders: Vec<_> = entries.flatten().map(|entry| entry.path()).collect();
    folders.sort();
    folders
        .iter()
        .map(|folder| Supply {
            kind: file(folder, "type"),
            scope: file(folder, "scope"),
            present: file(folder, "present"),
            capacity: file(folder, "capacity"),
            status: file(folder, "status"),
        })
        .collect()
}

/// The status now, read from sysfs: no service, no process.
pub fn read_status(paths: &Paths) -> Value {
    status_value(&read_supplies(paths))
}

/// `ic os power status [--json]`.
pub fn status(json: bool) -> Result<()> {
    if json {
        crate::ui::send_human_to_stderr();
    }
    let status = read_status(&Paths::here());
    if json {
        super::emit_json(&status);
        return Ok(());
    }
    if status["battery"] != true {
        crate::ui::quiet("This machine has no battery; it runs on mains power.");
        return Ok(());
    }
    let level = status["percent"]
        .as_u64()
        .map(|percent| format!("at {percent}%"))
        .unwrap_or_else(|| "at a level it does not say".into());
    let how = match status["charging"].as_bool() {
        Some(true) => ", charging",
        Some(false) => ", not charging",
        None => "",
    };
    crate::ui::done(&format!("Battery {level}{how}."));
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

    /// A folder of `/sys/class/power_supply/` as its files read: `(file, contents)`, contents as the kernel writes them.
    fn supply(files: &[(&str, &str)]) -> Supply {
        let get = |name: &str| {
            files
                .iter()
                .find(|(file, _)| *file == name)
                .map(|(_, text)| text.trim().to_string())
        };
        Supply {
            kind: get("type"),
            scope: get("scope"),
            present: get("present"),
            capacity: get("capacity"),
            status: get("status"),
        }
    }

    fn mains() -> Supply {
        supply(&[("type", "Mains\n"), ("online", "1\n")])
    }

    fn battery(capacity: &str, status: &str) -> Supply {
        supply(&[
            ("type", "Battery\n"),
            ("present", "1\n"),
            ("capacity", capacity),
            ("status", status),
            ("technology", "Li-ion\n"),
        ])
    }

    #[test]
    fn every_power_status_the_contract_shows_is_what_the_mapping_makes() {
        let golden = golden();
        let statuses = golden["powerStatus"].as_array().expect("examples");
        assert_eq!(
            status_value(&[mains(), battery("80\n", "Discharging\n")]),
            statuses[0]
        );
        assert_eq!(
            status_value(&[mains(), battery("100\n", "Full\n")]),
            statuses[1]
        );
        assert_eq!(
            status_value(&[supply(&[("type", "Battery\n"), ("status", "Unknown\n")])]),
            statuses[2]
        );
        assert_eq!(status_value(&[mains()]), statuses[3]);
        assert_eq!(statuses.len(), 4);
    }

    #[test]
    fn a_battery_says_how_full_it_is_and_whether_it_charges() {
        assert_eq!(
            status_value(&[battery("42\n", "Charging\n")]),
            json!({"battery": true, "percent": 42, "charging": true})
        );
        assert_eq!(
            status_value(&[battery("95", "Not charging")]),
            json!({"battery": true, "percent": 95, "charging": false})
        );
        // Out of range and out of shape: at most 100, and no level rather than a wrong one.
        assert_eq!(
            status_value(&[battery("104", "Full")]),
            json!({"battery": true, "percent": 100, "charging": true})
        );
        assert_eq!(
            status_value(&[battery("-3", "Mystery")]),
            json!({"battery": true, "percent": null, "charging": null})
        );
    }

    #[test]
    fn nothing_but_the_machines_own_battery_counts() {
        let mouse = supply(&[
            ("type", "Battery"),
            ("scope", "Device"),
            ("capacity", "12"),
            ("status", "Discharging"),
        ]);
        let empty_bay = supply(&[("type", "Battery"), ("present", "0")]);
        let usb = supply(&[("type", "USB"), ("online", "0")]);
        assert_eq!(
            status_value(&[mains(), mouse.clone(), empty_bay, usb]),
            json!({"battery": false, "percent": null, "charging": null})
        );
        assert_eq!(
            status_value(&[mouse, battery("60", "Charging")]),
            json!({"battery": true, "percent": 60, "charging": true})
        );
        assert_eq!(
            status_value(&[]),
            json!({"battery": false, "percent": null, "charging": null})
        );
    }

    #[test]
    fn two_batteries_read_as_one() {
        // A ThinkPad drains one at a time: the other idles at "Not charging", and the machine is on battery.
        assert_eq!(
            status_value(&[battery("90", "Not charging"), battery("41", "Discharging")]),
            json!({"battery": true, "percent": 66, "charging": false})
        );
        assert_eq!(
            status_value(&[battery("100", "Full"), battery("50", "Charging")]),
            json!({"battery": true, "percent": 75, "charging": true})
        );
        assert_eq!(
            status_value(&[battery("30", "Unknown"), battery("70", "Not charging")]),
            json!({"battery": true, "percent": 50, "charging": false})
        );
    }

    #[test]
    fn the_supplies_are_read_from_the_folders_under_the_root() {
        let root = tempfile::tempdir().expect("tempdir");
        let paths = Paths::under(root.path());
        assert_eq!(read_supplies(&paths), vec![]);
        let class = paths.power_supplies();
        for (name, files) in [
            ("AC", vec![("type", "Mains\n"), ("online", "1\n")]),
            (
                "BAT0",
                vec![
                    ("type", "Battery\n"),
                    ("capacity", "77\n"),
                    ("status", "Charging\n"),
                ],
            ),
        ] {
            let folder = class.join(name);
            std::fs::create_dir_all(&folder).expect("folder");
            for (file, text) in files {
                std::fs::write(folder.join(file), text).expect("file");
            }
        }
        let supplies = read_supplies(&paths);
        assert_eq!(
            supplies[1],
            supply(&[
                ("type", "Battery"),
                ("capacity", "77"),
                ("status", "Charging")
            ])
        );
        assert_eq!(
            status_value(&supplies),
            json!({"battery": true, "percent": 77, "charging": true})
        );
    }
}
