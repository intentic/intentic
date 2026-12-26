use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::Value;

use super::{tool, Paths};
use crate::util::{bail, Result};

/* THE SCREEN, AS THE SETTINGS VERBS REACH IT. The desktop edition's screen is a sway session of the `intentic` user
(_hosts/os/image/desktop), and these verbs change it through sway's IPC with `swaymsg`, as any Linux desktop's settings
would. The machine agent that runs them starts at boot, before anyone's session and with no SWAYSOCK of its own, so the
socket is looked for where the session is told to make it: `sway.sock` in its runtime folder. What a person sets here is
also written under /etc/intentic/sway.d, which the session's config includes, so it holds at the next start; the folder
is the `intentic` user's.

The server edition has no screen: there the screen verbs stop with exit code 4 and say so, which callers tell apart
from a failure. */

/// The exit code of a screen verb on an edition with no screen (the contract's IC_OS_NO_SCREEN_EXIT).
pub const NO_SCREEN: i32 = 4;

/// What swaymsg is given to answer: sway answers from memory.
const SWAYMSG_LIMIT: Duration = Duration::from_secs(10);

/// The folder sway's settings are written to, which the session's config includes (`include /etc/intentic/sway.d/*`).
pub fn settings_dir(paths: &Paths) -> PathBuf {
    paths.at("/etc/intentic/sway.d")
}

/// Stop with exit code 4 unless this machine is the edition with a screen.
pub fn require_screen() -> Result<()> {
    let paths = Paths::here();
    if super::has_screen(&paths) {
        return Ok(());
    }
    let release = super::release(&paths)?;
    let edition = release["edition"].as_str().unwrap_or_default();
    if edition != "desktop" {
        tool::exit_with(
            NO_SCREEN,
            &format!(
                "This machine is the {} edition of Intentic OS, which has no screen to set.",
                if edition.is_empty() {
                    "server"
                } else {
                    edition
                }
            ),
        );
    }
    Ok(())
}

/// The running sway's socket: SWAYSOCK when this process was started inside the session (the app is) and it is still
/// there, else the one in the session's runtime folder. None while no screen session runs.
pub fn socket() -> Option<PathBuf> {
    if let Some(sock) = std::env::var_os("SWAYSOCK")
        .filter(|sock| !sock.is_empty())
        .map(PathBuf::from)
        .filter(|sock| sock.exists())
    {
        return Some(sock);
    }
    let there = PathBuf::from(tool::session_runtime_dir(tool::uid())).join("sway.sock");
    there.exists().then_some(there)
}

/// The socket, or the stop for a screen whose session is not running (before sign-in, or between restarts).
pub fn require_socket() -> Result<PathBuf> {
    match socket() {
        Some(socket) => Ok(socket),
        None => bail!("The screen's session is not running right now, so the screen cannot be read or set. It starts with the machine; try again in a moment."),
    }
}

/// `swaymsg -t <kind>`, read: `get_outputs`, `get_inputs`.
pub fn get(socket: &Path, kind: &str) -> Result<Value> {
    let socket = socket.to_string_lossy();
    let said = tool::capture("swaymsg", &["-s", &socket, "-r", "-t", kind], SWAYMSG_LIMIT)?;
    serde_json::from_str(&said).map_err(|err| {
        crate::util::Fail(format!(
            "swaymsg -t {kind} answered what is not JSON: {err}"
        ))
    })
}

/// What sway answered a run of commands: Err with the first refusal's own words. Pure.
pub fn replies_ok(said: &str) -> std::result::Result<(), String> {
    let replies: Value =
        serde_json::from_str(said).map_err(|_| format!("sway answered: {}", said.trim()))?;
    let Some(replies) = replies.as_array() else {
        return Err(format!("sway answered: {}", said.trim()));
    };
    match replies.iter().find(|reply| reply["success"] != true) {
        None => Ok(()),
        Some(refused) => Err(refused["error"]
            .as_str()
            .unwrap_or("sway refused it")
            .to_string()),
    }
}

/// Run sway commands (joined with `;`, each answered in turn), and fail with sway's own words when one is refused.
/// swaymsg exits non-zero then, with the replies still on stdout.
pub fn command(socket: &Path, commands: &[String]) -> Result<()> {
    let socket = socket.to_string_lossy();
    let joined = commands.join("; ");
    let ran =
        crate::docker::run_bounded("swaymsg", &["-s", &socket, "-r", &joined], SWAYMSG_LIMIT)?;
    if ran.timed_out {
        bail!("sway did not answer within {}s.", SWAYMSG_LIMIT.as_secs());
    }
    replies_ok(&ran.stdout).map_err(|err| {
        if ran.stdout.trim().is_empty() {
            crate::util::Fail(tool::last_words(&ran.stdout, &ran.stderr, "swaymsg"))
        } else {
            crate::util::Fail(err)
        }
    })
}

/// A JSON number as people write it: whole numbers without a fraction (sway's `2.0` scale is `2`), the rest to three
/// decimals. Pure.
pub fn number(value: f64) -> Value {
    let rounded = (value * 1000.0).round() / 1000.0;
    if rounded.fract() == 0.0 && rounded.abs() < 1e15 {
        Value::from(rounded as i64)
    } else {
        Value::from(rounded)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// The replies recorded from sway 1.10.1 (headless): a command taken, and a keymap xkb could not build.
    #[test]
    fn a_refusal_is_said_in_sways_own_words() {
        assert_eq!(
            replies_ok(r#"[{"success": true}, {"success": true}]"#),
            Ok(())
        );
        assert_eq!(
            replies_ok(
                r#"[{"success": true}, {"success": false, "parse_error": false, "error": "Failed to compile keymap: [XKB-338] Couldn't find file \"symbols/zz\" in include paths"}]"#
            ),
            Err("Failed to compile keymap: [XKB-338] Couldn't find file \"symbols/zz\" in include paths".to_string())
        );
        assert!(replies_ok("not json").is_err());
        assert!(replies_ok("{}").is_err());
    }

    #[test]
    fn numbers_read_as_people_write_them() {
        assert_eq!(number(2.0), json!(2));
        assert_eq!(number(1.5), json!(1.5));
        assert_eq!(number(59.999), json!(59.999));
        assert_eq!(number(59.9994), json!(59.999));
        assert_eq!(number(60.0), json!(60));
    }

    #[test]
    fn settings_go_where_the_session_includes_them() {
        assert_eq!(
            settings_dir(&Paths::under(Path::new("/tmp/os"))),
            Path::new("/tmp/os/etc/intentic/sway.d")
        );
    }
}
