//! Which sandboxes may show windows on this computer's screen, and which act as the owner's own apps: System
//! settings' Sandbox windows, through the OS's own `ic os screen` (ic's os/screen.blood holds the rules and serves the sockets).
//! Off for every sandbox until the owner turns one on; the running service takes a change up within seconds. The same
//! section hands a sandbox this computer's game controllers or its virtual machines (`ic os devices`, ic's os/devices.blood),
//! which reach it when its container is next created, and the microphone and the camera, which it has at once. Only a local window calls these (capabilities/local.json): the
//! workspace's remote page has no way to them.

use std::time::Duration;

use intentic_ic_client::Ran;
use serde_json::Value;

/// `ic os screen status` lists this machine's sandboxes through docker: seconds.
const LIMIT: Duration = Duration::from_secs(30);

/// ic's exit on a machine that is not Intentic OS, and on an edition with no screen (the contract's
/// IC_OS_NO_SCREEN_EXIT): both mean there is nothing to show, never a failure.
const EXIT_NOT_OS: i32 = 3;
const EXIT_NO_SCREEN: i32 = 4;

fn run(args: &[&str]) -> Result<Ran, String> {
    let command = crate::os::ic_os_command(&crate::os::Image::installed(), args)?;
    let ran = intentic_ic_client::ask(command, LIMIT)
        .map_err(|error| format!("ic os would not run: {error}"))?;
    if ran.timed_out {
        return Err(format!(
            "ic os screen did not answer within {}s",
            LIMIT.as_secs()
        ));
    }
    Ok(ran)
}

/// An `ic os devices` verb, which nobody reads the answer of (recording.rs).
pub(super) fn devices(args: &[&str]) -> Result<(), String> {
    let ran = run(args)?;
    if ran.success() {
        Ok(())
    } else {
        Err(ran.why("ic os devices"))
    }
}

/// `{"available", "reason", "sandboxes": [{"slug", "allowed", "trusted", "controllers", "kvm", "microphone", "camera",
/// "microvm", "socket", "own"}]}` from
/// ic's last JSON line (the contract's IntenticOsScreenStatusSchema), or None for an answer this app cannot read. Pure.
pub fn status_from(stdout: &str) -> Option<Value> {
    let line = stdout
        .lines()
        .map(str::trim)
        .rfind(|line| line.starts_with('{'))?;
    let value: Value = serde_json::from_str(line).ok()?;
    let rows_read = value["sandboxes"].as_array()?.iter().all(|row| {
        row["slug"].as_str().is_some_and(crate::setup_link::is_slug)
            && [
                "allowed",
                "trusted",
                "controllers",
                "kvm",
                "microvm",
                "socket",
                "own",
            ]
            .iter()
            .all(|key| row[key].is_boolean())
            && ["microphone", "camera"]
                .iter()
                .all(|key| matches!(row[key].as_str(), Some("allowed" | "refused" | "asks")))
    });
    (rows_read
        && value["available"].is_boolean()
        && (value["reason"].is_null() || value["reason"].is_string()))
    .then_some(value)
}

fn read() -> Result<Option<Value>, String> {
    let ran = run(&["os", "screen", "status", "--json"])?;
    if matches!(ran.code, Some(EXIT_NOT_OS | EXIT_NO_SCREEN)) {
        return Ok(None);
    }
    if !ran.success() {
        return Err(ran.why("ic os screen status"));
    }
    status_from(&ran.answer)
        .map(Some)
        .ok_or_else(|| "ic os screen status said nothing this app can read".to_string())
}

#[tauri::command]
pub async fn os_screen_status() -> Result<Option<Value>, String> {
    if !crate::os::is_intentic_os() {
        return Ok(None);
    }
    tauri::async_runtime::spawn_blocking(read)
        .await
        .map_err(|_| "The screen's sandbox windows could not be read.".to_string())?
}

/// The `ic os screen` verb for one sandbox: may not draw, may draw in the amber frame, or may draw as the owner's own
/// apps. Pure.
fn screen_args(slug: &str, allowed: bool, trusted: bool) -> Vec<&str> {
    match (allowed, trusted) {
        (false, _) => vec!["os", "screen", "deny", slug],
        (true, false) => vec!["os", "screen", "allow", slug],
        (true, true) => vec!["os", "screen", "allow", slug, "--trusted"],
    }
}

/// Let one sandbox draw, as an ordinary sandbox or as the owner's own apps (`trusted`), or stop it (which closes its
/// windows), then the status after. The person at this screen pressed the card's switch: that is the owner's yes.
#[tauri::command]
pub async fn os_screen_allow(
    slug: String,
    allowed: bool,
    trusted: Option<bool>,
) -> Result<Option<Value>, String> {
    if !crate::setup_link::is_slug(&slug) {
        return Err(format!("{slug:?} is not a sandbox"));
    }
    tauri::async_runtime::spawn_blocking(move || {
        let ran = run(&screen_args(&slug, allowed, trusted == Some(true)))?;
        if !ran.success() {
            return Err(ran.why("ic os screen"));
        }
        read()
    })
    .await
    .map_err(|_| "The screen's sandbox windows could not be changed.".to_string())?
}

/// The `ic os devices` verb that grants one sandbox a device of this computer or withdraws it: `controllers` (its game
/// controllers), `kvm` (its hardware virtualization), the `microphone` or the `camera`, or None for a power the card does not
/// have. Pure.
fn device_args<'a>(slug: &'a str, power: &str, on: bool) -> Option<Vec<&'a str>> {
    let flag = match power {
        "controllers" => "--controllers",
        "kvm" => "--kvm",
        "microphone" => "--microphone",
        "camera" => "--camera",
        _ => return None,
    };
    Some(vec![
        "os",
        "devices",
        if on { "allow" } else { "deny" },
        slug,
        flag,
    ])
}

/// Grant one sandbox a device of this computer, or withdraw it, then the screen's status after (its rows carry every grant). The person at this screen pressed the card's switch: that is the owner's yes, and
/// ic takes it from nobody else.
#[tauri::command]
pub async fn os_screen_device(
    slug: String,
    power: String,
    on: bool,
) -> Result<Option<Value>, String> {
    if !crate::setup_link::is_slug(&slug) {
        return Err(format!("{slug:?} is not a sandbox"));
    }
    tauri::async_runtime::spawn_blocking(move || {
        let args =
            device_args(&slug, &power, on).ok_or_else(|| format!("{power:?} is not a device"))?;
        let ran = run(&args)?;
        if !ran.success() {
            return Err(ran.why("ic os devices"));
        }
        read()
    })
    .await
    .map_err(|_| "The sandbox's devices could not be changed.".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_card_asks_for_one_of_three_and_trust_only_with_leave_to_draw() {
        assert_eq!(
            screen_args("home", true, true),
            ["os", "screen", "allow", "home", "--trusted"]
        );
        assert_eq!(
            screen_args("home", true, false),
            ["os", "screen", "allow", "home"]
        );
        assert_eq!(
            screen_args("home", false, true),
            ["os", "screen", "deny", "home"]
        );
    }

    #[test]
    fn the_card_grants_or_withdraws_one_device_at_a_time_and_nothing_else() {
        assert_eq!(
            device_args("games", "controllers", true).unwrap(),
            ["os", "devices", "allow", "games", "--controllers"]
        );
        assert_eq!(
            device_args("winvm", "kvm", false).unwrap(),
            ["os", "devices", "deny", "winvm", "--kvm"]
        );
        assert_eq!(
            device_args("chat", "camera", true).unwrap(),
            ["os", "devices", "allow", "chat", "--camera"]
        );
        for power in ["", "gpu", "--kvm", "privileged"] {
            assert!(device_args("games", power, true).is_none(), "{power}");
        }
    }

    /// Every example of the contract's golden file reads here.
    #[test]
    fn every_status_the_contract_gives_reads_here() {
        let golden: Value = serde_json::from_str(include_str!(
            "../../../../../_shared/sandbox-contract/golden/intentic-os.json"
        ))
        .unwrap();
        for example in golden["screenStatus"].as_array().unwrap() {
            assert_eq!(status_from(&example.to_string()).as_ref(), Some(example));
        }
    }

    #[test]
    fn a_status_is_read_from_ics_last_json_line_and_nothing_malformed_passes() {
        let good = r#"{"available":true,"reason":null,"sandboxes":[{"slug":"work","allowed":true,"trusted":true,"controllers":true,"kvm":false,"microphone":"allowed","camera":"asks","microvm":false,"socket":true,"own":false},{"slug":"lab","allowed":false,"trusted":false,"controllers":false,"kvm":false,"microphone":"asks","camera":"refused","microvm":true,"socket":false,"own":true}]}"#;
        assert_eq!(
            status_from(&format!("fetching ic…\n{good}\n")).unwrap()["sandboxes"][1]["slug"],
            "lab"
        );
        let off =
            r#"{"available":false,"reason":"The screen service is not running.","sandboxes":[]}"#;
        assert_eq!(status_from(off).unwrap()["available"], false);
        for bad in [
            "",
            "not json",
            r#"{"available":true,"reason":null}"#,
            r#"{"available":"yes","reason":null,"sandboxes":[]}"#,
            r#"{"available":true,"reason":7,"sandboxes":[]}"#,
        ] {
            assert!(status_from(bad).is_none(), "{bad}");
        }
        for (part, wrong) in [
            (r#""slug":"work""#, r#""slug":"../x""#),
            (r#""allowed":true"#, r#""allowed":"yes""#),
            (r#""trusted":true"#, r#""trusted":"yes""#),
            (r#""controllers":true"#, r#""controllers":1"#),
            (r#""microphone":"allowed""#, r#""microphone":true"#),
            (r#","microvm":false"#, ""),
            (r#","socket":true"#, ""),
            (r#","own":false"#, ""),
        ] {
            let bad = good.replace(part, wrong);
            assert!(bad != good && status_from(&bad).is_none(), "{bad}");
        }
    }
}
