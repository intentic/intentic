use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use super::{read_json, Paths};
use crate::util::Result;

/* THE NVIDIA IMAGE'S DRIVER AND ITS KEY (ghcr.io/intentic/os-desktop-nvidia, _hosts/os-image/Containerfile.nvidia).
Its NVIDIA modules are signed with Intentic's machine owner key, which a machine booted with Secure Boot loads them by
only once a person has confirmed the key in the firmware's MOK manager at a restart. Until then, and on a card the
modules do not drive, the card runs on nouveau. `ic os nvidia` says which driver each NVIDIA card runs on and, while the
key waits for that confirmation, the password the MOK manager will ask for: what the desktop's notice shows, what a
person at the console reads, and what checks.sh holds each card to.

It reads three things, none of them root's: the image's driver.json (the version, the kernel the modules were built
for, their signer), the key's state that intentic-nvidia-key.service writes at each boot to
/var/lib/intentic-os/nvidia-key.json (`key`: enrolled, notNeeded, pending or failed; `password` while pending;
`secureBoot`: whether the kernel takes only modules signed by a key it trusts), and the kernel's PCI devices, for the
NVIDIA display controllers and the driver bound to each. */

/// NVIDIA's PCI vendor id, as sysfs writes it.
const NVIDIA: &str = "0x10de";

impl Paths {
    /// `{"version", "kernel", "signer", "fingerprint"}`, written by the image build; only the NVIDIA image has it.
    fn nvidia_driver(&self) -> PathBuf {
        self.at("/usr/lib/intentic-os/nvidia/driver.json")
    }

    /// `{"key", "password", "secureBoot", "checkedAt"}`, rewritten at each boot by intentic-nvidia-key.
    fn nvidia_key(&self) -> PathBuf {
        self.at("/var/lib/intentic-os/nvidia-key.json")
    }

    fn pci_devices(&self) -> PathBuf {
        self.at("/sys/bus/pci/devices")
    }
}

/// An NVIDIA display controller (PCI class 0x03…) and the kernel driver bound to it, if any.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Card {
    pub address: String,
    pub driver: Option<String>,
}

/// The NVIDIA cards under `paths`' sysfs, by PCI address.
pub fn cards(paths: &Paths) -> Vec<Card> {
    let read = |dir: &Path, name: &str| {
        std::fs::read_to_string(dir.join(name))
            .map(|text| text.trim().to_string())
            .unwrap_or_default()
    };
    let Ok(entries) = std::fs::read_dir(paths.pci_devices()) else {
        return Vec::new();
    };
    let mut cards: Vec<Card> = entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|dir| read(dir, "vendor") == NVIDIA && read(dir, "class").starts_with("0x03"))
        .map(|dir| Card {
            address: dir
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_default(),
            driver: std::fs::read_link(dir.join("driver"))
                .ok()
                .and_then(|link| {
                    link.file_name()
                        .map(|name| name.to_string_lossy().into_owned())
                }),
        })
        .collect();
    cards.sort_by(|a, b| a.address.cmp(&b.address));
    cards
}

/// `ic os nvidia [--json]`.
pub fn status(json: bool) -> Result<()> {
    if json {
        crate::ui::send_human_to_stderr();
    }
    let answer = read(&Paths::here());
    if json {
        super::emit_json(&answer);
    } else {
        let reading = human(&answer);
        crate::ui::report("NVIDIA graphics", None);
        crate::ui::note(&reading.lead);
        crate::ui::fields(&reading.fields);
        for note in &reading.notes {
            crate::ui::note(note);
        }
    }
    Ok(())
}

/// The answer, from the files and devices under `paths`.
pub fn read(paths: &Paths) -> Value {
    answer(
        read_json(&paths.nvidia_driver()).as_ref(),
        read_json(&paths.nvidia_key()).as_ref(),
        &cards(paths),
    )
}

/// `{image, version, cards: [{address, driver}], key, secureBoot, password}` from what was read. Pure. `key` is null
/// until intentic-nvidia-key has run (and on an image without the driver), `password` is there only while the key is
/// pending, and a state of another shape than the unit writes reads as unknown rather than as a step to take.
pub fn answer(driver: Option<&Value>, key: Option<&Value>, cards: &[Card]) -> Value {
    let state = key
        .and_then(|key| key["key"].as_str())
        .filter(|state| ["enrolled", "notNeeded", "pending", "failed"].contains(state));
    let password = key
        .filter(|_| state == Some("pending"))
        .and_then(|key| key["password"].as_str())
        .filter(|password| !password.is_empty());
    json!({
        "image": driver.is_some(),
        "version": driver.and_then(|driver| driver["version"].as_str()),
        "cards": cards
            .iter()
            .map(|card| json!({ "address": card.address, "driver": card.driver }))
            .collect::<Vec<_>>(),
        "key": driver.and(state),
        "secureBoot": driver.and(key).and_then(|key| key["secureBoot"].as_bool()),
        "password": driver.and(password),
    })
}

/// What a person reads: a lead sentence, the facts, then what to do. Pure.
pub struct Reading {
    pub lead: String,
    pub fields: Vec<(String, String)>,
    pub notes: Vec<String>,
}

pub fn human(answer: &Value) -> Reading {
    let mut fields = Vec::new();
    let mut notes = Vec::new();
    let cards = answer["cards"].as_array().cloned().unwrap_or_default();
    let version = answer["version"].as_str().unwrap_or("?");
    for card in &cards {
        fields.push((
            format!("Card {}", card["address"].as_str().unwrap_or("?")),
            match card["driver"].as_str() {
                Some("nvidia") => format!("NVIDIA's driver {version}"),
                Some("nouveau") => "the open driver (nouveau)".to_string(),
                Some(other) => other.to_string(),
                None => "no driver".to_string(),
            },
        ));
    }
    let on = |driver: &str| cards.iter().any(|card| card["driver"] == driver);
    let lead = if answer["image"] != true {
        "This image carries no NVIDIA driver; the NVIDIA image is ghcr.io/intentic/os-desktop-nvidia.".to_string()
    } else if cards.is_empty() {
        "This computer has no NVIDIA graphics card, so NVIDIA's driver stays unloaded.".to_string()
    } else if answer["key"] == "pending" {
        let password = answer["password"].as_str().unwrap_or("?");
        fields.push(("Password".to_string(), password.to_string()));
        notes.push(
            "1. Restart. 2. When a blue screen says \"Press any key to perform MOK management\", press a key within \
             10 seconds. 3. Choose \"Enroll MOK\", then \"Continue\", then \"Yes\". 4. Type the password and press \
             Enter. 5. Choose \"Reboot\"."
                .to_string(),
        );
        notes.push(
            "If the blue screen goes by, this computer asks again at the next restart, with the same password."
                .to_string(),
        );
        "Secure Boot loads NVIDIA's driver only once this computer trusts the key Intentic signs it with, which a \
         person confirms at the next restart; until then the card runs on the open driver:"
            .to_string()
    } else if on("nvidia") {
        format!("The NVIDIA graphics card runs on NVIDIA's driver, version {version}.")
    } else if answer["key"] == "failed" {
        "This computer's firmware would not take the key NVIDIA's driver is signed with, so with Secure Boot on the \
         card runs on the open driver; NVIDIA's driver loads here only with Secure Boot off."
            .to_string()
    } else if on("nouveau") {
        notes.push(
            "NVIDIA's open modules drive Turing (GeForce 16, RTX 20) and later cards; `journalctl -k -g NVRM` says \
             why the driver did not load."
                .to_string(),
        );
        "The NVIDIA graphics card runs on the open driver (nouveau): NVIDIA's driver did not load."
            .to_string()
    } else {
        "No driver holds the NVIDIA graphics card; `journalctl -k -g NVRM` says why NVIDIA's did not load.".to_string()
    };
    Reading {
        lead,
        fields,
        notes,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn driver() -> Value {
        json!({ "version": "620.73.04", "kernel": "7.3.8-200.fc44.x86_64", "signer": "Intentic OS kernel modules",
                "fingerprint": "aa:bb" })
    }

    fn card(driver: Option<&str>) -> Card {
        Card {
            address: "0000:01:00.0".to_string(),
            driver: driver.map(str::to_string),
        }
    }

    fn text(reading: &Reading) -> String {
        let mut out = reading.lead.clone();
        for (name, value) in &reading.fields {
            out.push_str(&format!("\n{name}: {value}"));
        }
        for note in &reading.notes {
            out.push_str(&format!("\n{note}"));
        }
        out
    }

    #[test]
    fn a_pending_key_gives_the_password_and_the_steps() {
        let key = json!({ "key": "pending", "password": "04817263", "secureBoot": true, "checkedAt": "2026-12-07T10:00:00Z" });
        let said = answer(Some(&driver()), Some(&key), &[card(Some("nouveau"))]);
        assert_eq!(
            said,
            json!({
                "image": true,
                "version": "620.73.04",
                "cards": [{ "address": "0000:01:00.0", "driver": "nouveau" }],
                "key": "pending",
                "secureBoot": true,
                "password": "04817263",
            })
        );
        let reading = text(&human(&said));
        assert!(reading.contains("Password: 04817263"));
        assert!(reading.contains("Enroll MOK") && reading.contains("open driver (nouveau)"));
    }

    #[test]
    fn the_password_shows_only_while_the_key_is_pending() {
        let key = json!({ "key": "enrolled", "password": "04817263", "secureBoot": true });
        let said = answer(Some(&driver()), Some(&key), &[card(Some("nvidia"))]);
        assert_eq!(said["password"], Value::Null);
        assert_eq!(said["key"], "enrolled");
        assert!(human(&said)
            .lead
            .contains("NVIDIA's driver, version 620.73.04"));
    }

    #[test]
    fn no_card_and_no_image_say_so() {
        let key = json!({ "key": "notNeeded", "password": null, "secureBoot": false });
        let none = answer(Some(&driver()), Some(&key), &[]);
        assert_eq!(none["cards"], json!([]));
        assert!(human(&none).lead.contains("no NVIDIA graphics card"));

        let plain = answer(None, Some(&key), &[card(Some("nouveau"))]);
        assert_eq!(plain["image"], false);
        assert_eq!(plain["key"], Value::Null);
        assert_eq!(plain["secureBoot"], Value::Null);
        assert!(human(&plain).lead.contains("carries no NVIDIA driver"));
    }

    #[test]
    fn nouveau_with_nothing_to_wait_for_is_a_driver_that_did_not_load() {
        for state in ["notNeeded", "enrolled"] {
            let key = json!({ "key": state, "secureBoot": state == "enrolled" });
            let said = human(&answer(
                Some(&driver()),
                Some(&key),
                &[card(Some("nouveau"))],
            ));
            assert!(said.lead.contains("did not load"), "{state}: {}", said.lead);
        }
        let failed = json!({ "key": "failed", "secureBoot": true });
        let said = human(&answer(
            Some(&driver()),
            Some(&failed),
            &[card(Some("nouveau"))],
        ));
        assert!(said.lead.contains("only with Secure Boot off"));
    }

    #[test]
    fn a_state_of_another_shape_is_unknown() {
        let odd = json!({ "key": "maybe", "password": "1" });
        let said = answer(Some(&driver()), Some(&odd), &[card(None)]);
        assert_eq!(said["key"], Value::Null);
        assert_eq!(said["password"], Value::Null);
        assert!(text(&human(&said)).contains("no driver"));
        assert_eq!(answer(Some(&driver()), None, &[])["key"], Value::Null);
    }

    #[cfg(unix)]
    #[test]
    fn cards_are_nvidia_display_controllers_with_their_bound_driver() {
        let dir = tempfile::tempdir().expect("tempdir");
        let paths = Paths::under(dir.path());
        let devices = paths.pci_devices();
        let drivers = dir.path().join("sys/bus/pci/drivers");
        for name in ["nvidia", "snd_hda_intel", "i915"] {
            std::fs::create_dir_all(drivers.join(name)).expect("driver dir");
        }
        // (address, vendor, class, driver): the card, its HDMI audio, an Intel GPU, and a second card with no driver.
        for (address, vendor, class, bound) in [
            ("0000:01:00.0", "0x10de", "0x030000", Some("nvidia")),
            ("0000:01:00.1", "0x10de", "0x040300", Some("snd_hda_intel")),
            ("0000:00:02.0", "0x8086", "0x030000", Some("i915")),
            ("0000:02:00.0", "0x10de", "0x030200", None),
        ] {
            let device = devices.join(address);
            std::fs::create_dir_all(&device).expect("device dir");
            std::fs::write(device.join("vendor"), format!("{vendor}\n")).expect("vendor");
            std::fs::write(device.join("class"), format!("{class}\n")).expect("class");
            if let Some(bound) = bound {
                std::os::unix::fs::symlink(drivers.join(bound), device.join("driver"))
                    .expect("driver link");
            }
        }
        assert_eq!(
            cards(&paths),
            vec![
                Card {
                    address: "0000:01:00.0".to_string(),
                    driver: Some("nvidia".to_string())
                },
                Card {
                    address: "0000:02:00.0".to_string(),
                    driver: None
                },
            ]
        );

        std::fs::create_dir_all(paths.nvidia_driver().parent().expect("parent"))
            .expect("driver.json dir");
        std::fs::write(paths.nvidia_driver(), driver().to_string()).expect("driver.json");
        std::fs::create_dir_all(paths.nvidia_key().parent().expect("parent")).expect("state dir");
        std::fs::write(
            paths.nvidia_key(),
            r#"{"key":"enrolled","password":null,"secureBoot":true}"#,
        )
        .expect("state");
        let said = read(&paths);
        assert_eq!(said["image"], true);
        assert_eq!(said["cards"][0]["driver"], "nvidia");
        assert_eq!(said["cards"][1]["driver"], Value::Null);
        assert_eq!(said["key"], "enrolled");
    }
}
