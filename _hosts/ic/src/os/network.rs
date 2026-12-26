use std::io::{IsTerminal as _, Read as _};
use std::time::Duration;

use serde_json::{json, Value};

use super::{base, tool};
use crate::util::{bail, Result};

/* `ic os network`: HOW THIS MACHINE IS ONLINE, AND THE WI-FI IT JOINS. The base (base.rs) runs the network: it joins the
networks and keeps what they took, so the machine rejoins at its next start before anyone signs in.

A password never rides on a command line, where anyone on the machine reads it (`ps`): ic takes it on its stdin
(`--password-stdin`) or from a hidden prompt, and hands it on over the base's socket. */

/// Listening for networks: the adapter tunes in to each channel in turn.
const SCAN_LIMIT: Duration = Duration::from_secs(30);
/// Joining one, with a radio that is slow to be let in.
const JOIN_LIMIT: Duration = Duration::from_secs(60);
/// Forgetting one, turning the radio on or off.
const CHANGE_LIMIT: Duration = Duration::from_secs(20);

/// The exit code for a network that needs a password it was not given, or refused the one given (the contract's
/// IC_OS_WIFI_PASSWORD_EXIT).
pub const WIFI_PASSWORD: i32 = 5;

/// A network's name as ic takes it: what a network can broadcast, 1 to 32 bytes. Pure.
pub fn valid_ssid(ssid: &str) -> bool {
    !ssid.is_empty() && ssid.len() <= 32
}

/// How this machine is online now, as `ic os network status --json` says it.
pub fn read_status() -> Result<Value> {
    Ok(base::network_value(&base::question("Network")?))
}

/// `ic os network status [--json]`.
pub fn status(json: bool) -> Result<()> {
    if json {
        crate::ui::send_human_to_stderr();
    }
    let status = read_status()?;
    if json {
        super::emit_json(&status);
        return Ok(());
    }
    if status["connected"] != true {
        crate::ui::quiet("This machine is not connected to a network.");
        return Ok(());
    }
    let name = status["name"].as_str().unwrap_or("a network");
    match status["signal"].as_u64() {
        Some(signal) => crate::ui::done(&format!(
            "Connected to the Wi-Fi network {name} (signal {signal}%)."
        )),
        None if status["kind"] == "wifi" => {
            crate::ui::done(&format!("Connected to the Wi-Fi network {name}."))
        }
        None => crate::ui::done(&format!("Connected by cable ({name}).")),
    }
    Ok(())
}

/// `ic os network wifi list [--json]`: listens first.
pub fn wifi_list(json: bool) -> Result<()> {
    if json {
        crate::ui::send_human_to_stderr();
    }
    let reply = base::told(&json!({ "Wifi": { "scan": true } }), SCAN_LIMIT)?;
    let list = base::wifi_value(&reply["Wifi"]);
    let adapter = list["adapter"] == true;
    let enabled = list["enabled"] == true;
    if json {
        super::emit_json(&list);
        return Ok(());
    }
    if !adapter {
        crate::ui::quiet("This machine has no Wi-Fi.");
        return Ok(());
    }
    if !enabled {
        crate::ui::quiet("Wi-Fi is turned off (ic os network wifi on).");
        return Ok(());
    }
    let networks = list["networks"].as_array().cloned().unwrap_or_default();
    if networks.is_empty() {
        crate::ui::quiet("No Wi-Fi network is in reach.");
        return Ok(());
    }
    crate::ui::report("Wi-Fi networks in reach", None);
    let fields: Vec<(String, String)> = networks
        .iter()
        .map(|network| {
            let mut words = vec![format!("{}%", network["signal"])];
            if network["secured"] == true {
                words.push("password".to_string());
            }
            if network["known"] == true {
                words.push("joined before".to_string());
            }
            if network["active"] == true {
                words.push("in use".to_string());
            }
            (
                network["ssid"].as_str().unwrap_or_default().to_string(),
                words.join(", "),
            )
        })
        .collect();
    crate::ui::fields(&fields);
    Ok(())
}

/// The password the caller handed over on stdin: its first line, nothing when it sent none.
fn password_from_stdin() -> Result<Option<String>> {
    let mut text = String::new();
    std::io::stdin()
        .take(4096)
        .read_to_string(&mut text)
        .map_err(|err| {
            crate::util::Fail(format!("could not read the password from stdin: {err}"))
        })?;
    let line = text.lines().next().unwrap_or_default().to_string();
    Ok(Some(line).filter(|line| !line.is_empty()))
}

/// Whether the network let this machine in with this password.
fn joined(ssid: &str, password: &str) -> Result<bool> {
    let request = json!({ "JoinWifi": { "ssid": ssid, "password": password } });
    Ok(base::told(&request, JOIN_LIMIT)? != "NeedsPassword")
}

/// `ic os network wifi connect [--password-stdin] <ssid>`. The base finds out what the network asks for. It is asked
/// without a password first, so a person is only asked for one when there is one to give.
pub fn wifi_connect(ssid: &str, password_stdin: bool) -> Result<()> {
    if !valid_ssid(ssid) {
        bail!("{ssid:?} is not a Wi-Fi network's name (1 to 32 bytes).");
    }
    let password = if password_stdin {
        password_from_stdin()?
    } else {
        None
    };
    crate::ui::note(&format!("joining {ssid}…"));
    let mut there = joined(ssid, password.as_deref().unwrap_or_default())?;
    let mut given = password.is_some();
    if !there && !given && std::io::stdin().is_terminal() {
        let asked = crate::ui::secret(
            &format!("{ssid} needs its password."),
            "It is kept on this machine, which rejoins the network by itself from now on.",
        );
        if let Some(password) = asked.filter(|password| !password.is_empty()) {
            given = true;
            there = joined(ssid, &password)?;
        }
    }
    if !there {
        tool::exit_with(
            WIFI_PASSWORD,
            &if given {
                format!("{ssid} did not take that password.")
            } else {
                format!("{ssid} needs its password: give it on stdin with --password-stdin.")
            },
        );
    }
    crate::ui::done(&format!(
        "Connected to {ssid}. This machine rejoins it by itself from now on."
    ));
    Ok(())
}

/// `ic os network wifi forget <ssid>`; a network this machine never joined is not a failure.
pub fn wifi_forget(ssid: &str) -> Result<()> {
    if !valid_ssid(ssid) {
        bail!("{ssid:?} is not a Wi-Fi network's name (1 to 32 bytes).");
    }
    base::tell(&json!({ "ForgetWifi": { "ssid": ssid } }), CHANGE_LIMIT)?;
    crate::ui::done(&format!(
        "Forgot {ssid}: this machine no longer joins it by itself."
    ));
    Ok(())
}

/// `ic os network wifi on|off`.
pub fn wifi_radio(on: bool) -> Result<()> {
    base::tell(&json!({ "SwitchWifi": { "on": on } }), CHANGE_LIMIT)?;
    crate::ui::done(if on { "Wi-Fi is on." } else { "Wi-Fi is off." });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_network_name_is_one_to_thirty_two_bytes() {
        assert!(valid_ssid("Home Fiber"));
        assert!(valid_ssid(&"x".repeat(32)));
        assert!(!valid_ssid(""));
        assert!(!valid_ssid(&"x".repeat(33)));
        // Sixteen two-byte letters fit; seventeen do not.
        assert!(valid_ssid(&"ü".repeat(16)));
        assert!(!valid_ssid(&"ü".repeat(17)));
    }
}
