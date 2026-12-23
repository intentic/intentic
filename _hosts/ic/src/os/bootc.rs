use std::process::{Command, Stdio};
use std::time::Duration;

use serde_json::{json, Value};

use super::base;
use crate::util::{bail, Fail, Result};

/* bootc AND systemctl AS ic ASKS THEM. Both need root: the image's sudoers rule lets the `intentic` user run them without
a password (`/etc/sudoers.d/intentic-os`), so a run that is not root goes through `sudo -n`, which fails at once rather
than waiting at a password prompt nobody can see. Every call has a deadline: a registry that stops answering mid-pull
must not park the machine agent's tool call for good. */

/// How long `bootc status` may take.
const STATUS_LIMIT: Duration = Duration::from_secs(60);

/// `program args…`, through `sudo -n` unless this run is root already.
pub fn privileged(program: &str, args: &[&str]) -> Command {
    let mut command = if crate::docker::is_root() {
        Command::new(program)
    } else {
        let mut sudo = Command::new("sudo");
        sudo.arg("-n").arg(program);
        sudo
    };
    command.args(args);
    command
}

/// The command line a person would type for it, for messages.
fn spelled(program: &str, args: &[&str]) -> String {
    let sudo = if crate::docker::is_root() {
        ""
    } else {
        "sudo "
    };
    format!("{sudo}{program} {}", args.join(" "))
}

/// Run it with a deadline and keep what it printed; Err with its own words when it fails.
pub fn capture(program: &str, args: &[&str], limit: Duration) -> Result<String> {
    let ran = crate::docker::bounded(privileged(program, args), limit)?;
    if ran.timed_out {
        bail!(
            "{} did not finish within {}s.",
            spelled(program, args),
            limit.as_secs()
        );
    }
    if ran.code != Some(0) {
        let said = if ran.stderr.trim().is_empty() {
            ran.stdout.trim()
        } else {
            ran.stderr.trim()
        };
        bail!("{} failed: {said}", spelled(program, args));
    }
    Ok(ran.stdout)
}

/// Run it with its output on this terminal as it goes (a download's progress), killed at the deadline.
pub fn stream(program: &str, args: &[&str], limit: Duration) -> Result<()> {
    let mut child = privileged(program, args)
        .stdin(Stdio::null())
        .spawn()
        .map_err(|err| Fail(format!("could not run {}: {err}", spelled(program, args))))?;
    // The exit is heard the moment it happens; nothing wakes before it or the deadline.
    match intentic_bounded::wait_within(&mut child, limit)? {
        Some(status) if status.success() => Ok(()),
        Some(status) => bail!("{} failed ({status}).", spelled(program, args)),
        None => {
            let _ = child.kill();
            let _ = child.wait();
            bail!(
                "{} did not finish within {} minutes and was stopped.",
                spelled(program, args),
                limit.as_secs() / 60
            );
        }
    }
}

/// `bootc status --json`, read.
pub fn status() -> Result<Value> {
    if base::here() {
        return base::status();
    }
    let said = capture("bootc", &["status", "--json"], STATUS_LIMIT)?;
    serde_json::from_str(said.trim())
        .map_err(|err| Fail(format!("bootc status answered what is not JSON: {err}")))
}

/* WHAT CHANGES THE SYSTEM, whichever one the image has: the base (base.rs), or bootc and systemd in the Fedora image,
which stays until the base has a desktop. */

/// How long asking whether a newer image is out may take.
const CHECK_LIMIT: Duration = Duration::from_secs(5 * 60);
/// How long a download and stage may take: an OS image is gigabytes, on whatever link the machine has.
const STAGE_LIMIT: Duration = Duration::from_secs(2 * 60 * 60);
/// How long queueing the rollback deployment may take (nothing is downloaded).
const ROLLBACK_LIMIT: Duration = Duration::from_secs(5 * 60);
/// How long the system may take to accept that it goes down.
const DOWN_LIMIT: Duration = Duration::from_secs(60);

/// Asks the channel whether a newer image is out; `status` says it from then on.
pub fn look() -> Result<()> {
    if base::here() {
        return base::look(None).map(|_| ());
    }
    capture("bootc", &["upgrade", "--check"], CHECK_LIMIT).map(|_| ())
}

/// Downloads the channel's newest image and stages it for the next boot.
pub fn stage() -> Result<()> {
    if base::here() {
        return base::stage(None).map(|_| ());
    }
    stream("bootc", &["upgrade"], STAGE_LIMIT)
}

/// The other system from the next boot on.
pub fn go_back() -> Result<()> {
    if base::here() {
        return base::tell(&json!("GoBack"), ROLLBACK_LIMIT);
    }
    capture("bootc", &["rollback"], ROLLBACK_LIMIT).map(|_| ())
}

/// Another channel's image of the same edition from the next boot on.
pub fn follow(repository: &str, channel: &str) -> Result<()> {
    if base::here() {
        return base::follow(channel);
    }
    stream(
        "bootc",
        &["switch", &format!("{repository}:{channel}")],
        STAGE_LIMIT,
    )
}

/// The machine restarts, or turns off.
pub fn go_down(off: bool) -> Result<()> {
    if base::here() {
        let asked = if off { "PowerOff" } else { "Restart" };
        return base::tell(&json!(asked), DOWN_LIMIT);
    }
    let verb = if off { "poweroff" } else { "reboot" };
    capture("systemctl", &[verb], DOWN_LIMIT).map(|_| ())
}
