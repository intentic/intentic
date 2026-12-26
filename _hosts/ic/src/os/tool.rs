use std::ffi::OsString;
use std::os::unix::fs::MetadataExt as _;
use std::process::Command;
use std::time::Duration;

use crate::util::{bail, Result};

/* THE SESSION'S OWN TOOLS AS THE SETTINGS VERBS RUN THEM: wpctl, pactl and swaymsg, as the user ic runs as. Every call has
a deadline: a sound server that stops answering must not park the machine agent's tool call, or the desktop app's card,
for good. A tool that fails is answered in its own words, which are the only diagnosis there is. */

/// `program args…` with a deadline: what it printed on stdout, or Err with what it said on its way out.
pub fn capture(program: &str, args: &[&str], limit: Duration) -> Result<String> {
    finish(
        program,
        args,
        limit,
        crate::docker::run_bounded(program, args, limit)?,
    )
}

/// [`capture`] for a tool that talks to the session's own services (wpctl to the sound server): `XDG_RUNTIME_DIR`
/// names the session's folder, which the screen's session sets, and which a shell without a login (or root at the console)
/// may not.
pub fn capture_in_session(program: &str, args: &[&str], limit: Duration) -> Result<String> {
    let mut command = in_session(program);
    command.args(args);
    finish(
        program,
        args,
        limit,
        crate::docker::bounded(command, limit)?,
    )
}

/// `program` set to reach the session's own services, as [`capture_in_session`] runs it: also how `ic os watch` starts
/// `pactl subscribe` on the sound server.
pub fn in_session(program: &str) -> Command {
    let mut command = Command::new(program);
    let runtime = sound_runtime_dir(std::env::var_os("XDG_RUNTIME_DIR"), uid());
    command.env("XDG_RUNTIME_DIR", runtime);
    command
}

fn sound_runtime_dir(inherited: Option<OsString>, uid: Option<u32>) -> OsString {
    inherited
        .filter(|dir| {
            let Some(uid) = uid.filter(|&uid| uid != 0) else {
                return false;
            };
            // A shell started by su can inherit the previous user's runtime directory.
            std::fs::metadata(dir).is_ok_and(|meta| meta.is_dir() && meta.uid() == uid)
        })
        .unwrap_or_else(|| session_runtime_dir(uid).into())
}

fn finish(
    program: &str,
    args: &[&str],
    limit: Duration,
    ran: crate::docker::Bounded,
) -> Result<String> {
    if ran.timed_out {
        bail!(
            "{program} {} did not answer within {}s.",
            args.first().copied().unwrap_or_default(),
            limit.as_secs()
        );
    }
    if ran.code != Some(0) {
        bail!("{}", last_words(&ran.stdout, &ran.stderr, program));
    }
    Ok(ran.stdout)
}

/// What a tool said on its way out: its last line on stderr, else on stdout, else that it failed. `Error: ` and
/// `error: ` prefixes go, since the sentence is quoted inside one of ic's own. Pure.
pub fn last_words(stdout: &str, stderr: &str, program: &str) -> String {
    let last = |text: &str| {
        text.lines()
            .map(str::trim)
            .rfind(|line| !line.is_empty())
            .map(str::to_string)
    };
    let said = last(stderr).or_else(|| last(stdout));
    match said {
        Some(line) => {
            let bare = line
                .strip_prefix("Error: ")
                .or_else(|| line.strip_prefix("error: "))
                .unwrap_or(&line);
            format!("{program}: {bare}")
        }
        None => format!("{program} failed and said nothing."),
    }
}

/// Stop the verb with one sentence and `code`, for a caller that tells outcomes apart by the exit code (the contract
/// names each: a Wi-Fi network that needs its password, a screen verb on an edition with none, a drive too big).
pub fn exit_with(code: i32, message: &str) -> ! {
    crate::ui::error(message);
    std::process::exit(code);
}

/// The uid ic runs as. The settings verbs reach the `intentic` user's own session services (its sound server, its
/// screen), whose sockets live under `/run/user/<uid>`. Asked of the kernel: it was a spawned `id -u` before every
/// wpctl call (2026-12-07).
pub fn uid() -> Option<u32> {
    // SAFETY: getuid cannot fail and touches no memory.
    Some(unsafe { libc::getuid() })
}

/// The uid of the `intentic` user, fixed by the image (its /etc/passwd): whose session root reaches into.
pub const INTENTIC_UID: u32 = 1000;

/// The runtime folder of the session the settings verbs act on: the caller's own, or, for root (the base's own services,
/// a person at the console), the `intentic` user's, whose screen and sound these are. Pure.
pub fn session_runtime_dir(uid: Option<u32>) -> String {
    match uid {
        Some(0) | None => format!("/run/user/{INTENTIC_UID}"),
        Some(uid) => format!("/run/user/{uid}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tool_is_quoted_by_its_last_line_without_its_own_error_prefix() {
        assert_eq!(
            last_words("", "Warning: x\nError: Connection refused\n", "pactl"),
            "pactl: Connection refused"
        );
        assert_eq!(
            last_words("Volume: 0.40\n\n", "", "wpctl"),
            "wpctl: Volume: 0.40"
        );
        assert_eq!(
            last_words("  ", "", "swaymsg"),
            "swaymsg failed and said nothing."
        );
    }

    #[test]
    fn root_acts_on_the_intentic_users_session_and_anyone_else_on_their_own() {
        assert_eq!(session_runtime_dir(Some(1001)), "/run/user/1001");
        assert_eq!(session_runtime_dir(Some(0)), "/run/user/1000");
        assert_eq!(session_runtime_dir(None), "/run/user/1000");
    }

    #[test]
    fn sound_ignores_a_runtime_directory_inherited_from_another_user() {
        let dir = tempfile::tempdir().expect("runtime directory");
        let owner = dir.path().metadata().unwrap().uid();
        let user = if owner == INTENTIC_UID {
            1001
        } else {
            INTENTIC_UID
        };
        let inherited = dir.path().as_os_str().to_owned();
        assert_eq!(
            sound_runtime_dir(Some(inherited.clone()), Some(user)),
            OsString::from(session_runtime_dir(Some(user)))
        );
        if owner != 0 {
            assert_eq!(
                sound_runtime_dir(Some(inherited.clone()), Some(owner)),
                inherited
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_tool_says_what_it_printed_and_a_failure_is_its_own_words() {
        let limit = Duration::from_secs(20);
        assert_eq!(capture("echo", &["said"], limit).expect("it ran"), "said");
        let failed =
            capture("sh", &["-c", "echo 'Error: nope' >&2; exit 4"], limit).expect_err("it failed");
        assert_eq!(failed.0, "sh: nope");
    }
}
