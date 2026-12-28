use std::time::Duration;

use serde_json::{json, Value};

use super::base::{self, Image, Standing};
use super::policy::{self, Updates};
use super::update_trial::{self, Trials};
use super::{reboot, Paths};
use crate::sandbox::now_ms;
use crate::util::{bail, Result};

/* MOVING THE MACHINE BETWEEN SYSTEMS. The base keeps two: the one that runs and one more, staged for the next start or
kept to go back to. `ic os update` downloads a newer system of the channel this machine follows and stages it; nothing
restarts until a reboot, which `--apply` makes the orderly way (reboot.rs). `rollback` queues the other system, `channel`
stages the same edition from another channel. A newer system is only ever applied by a reboot somebody asked for: the
base's daily update (`--scheduled`) stages, and the owner approves the reboot from the agent's card or the desktop app.

A system that failed here is never staged again (update_trial.rs): `ic os update` asks the channel first and stops
before downloading when its newest is one whose first start the base went back from, and it records each digest it stages
so the next start can say whether it stuck. One that the owner went back from stays on the disk beside the one that runs,
and the daily update does not put it in place for the next start again; asked for by hand it comes back. */

/// What `ic os update` was asked to do.
pub struct Args {
    pub check: bool,
    pub json: bool,
    pub apply: bool,
    pub scheduled: bool,
}

/// `ic os update [--check [--json]] [--apply] [--scheduled]`.
pub fn run(args: Args) -> Result<()> {
    if args.check {
        return check(args.json);
    }
    if args.scheduled && policy::current().updates == Updates::Off {
        crate::ui::quiet(
            "Automatic OS updates are off (updates: off in /etc/intentic/os.json); nothing was checked.",
        );
        return Ok(());
    }
    let paths = Paths::here();
    // What the starts since the last run say (a staged system that did not stick is failed from now on), and whether the
    // channel's newest is one of those: then nothing is downloaded, and the owner is not asked again.
    base::look(None)?;
    let before = base::standing()?;
    let trials = update_trial::settled(&paths, &before, None, now_ms());
    let offered = check_value(&before, &trials);
    if !offered["failed"].is_null() {
        crate::ui::warn(&failed_sentence(&offered["failed"]));
        return Ok(());
    }
    if let Some(version) = left_behind(&before).filter(|_| args.scheduled) {
        crate::ui::quiet(&format!(
            "This machine was taken back from the newest OS image ({version}), so it is not staged by itself. The \
             channel's next image is; ic os update stages this one."
        ));
        return Ok(());
    }
    crate::ui::note("downloading the newest OS image of this machine's channel and staging it for the next boot…");
    base::stage(None)?;
    let Some(staged) = base::standing()?.staged else {
        crate::ui::done("This machine already runs the newest OS image; nothing was staged.");
        return Ok(());
    };
    let version = &staged.version;
    if !record_staged(&paths, &staged) {
        // The channel went back to a failed system between the check and the download.
        bail!(
            "{version} was staged, an image that already failed its health checks on this machine. Do not restart into it: \
             the next ic os update stages the channel's next image."
        );
    }
    if !args.apply {
        crate::ui::done(&format!(
            "Staged {version}; it runs from the next boot (ic os reboot, or ic os update --apply)."
        ));
        return Ok(());
    }
    crate::ui::note(&format!("staged {version}; rebooting into it."));
    reboot::orderly()
}

/// The channel's newest version when it is the system that a rollback goes to: this machine ran it, and was taken back.
/// Pure.
fn left_behind(standing: &Standing) -> Option<&str> {
    let newest = standing.newest.as_ref()?;
    let other = standing.rollback.as_ref()?;
    (other.digest == newest.digest).then_some(newest.version.as_str())
}

/// `ic os update --check`: ask the channel for its newest, then say how that compares.
fn check(json: bool) -> Result<()> {
    if json {
        crate::ui::send_human_to_stderr();
    }
    base::look(None)?;
    let standing = base::standing()?;
    let mut trials = update_trial::read(&Paths::here());
    trials.settle(&standing, None, now_ms());
    let answer = check_value(&standing, &trials);
    if json {
        super::emit_json(&answer);
    } else if answer["available"] == true {
        crate::ui::done(&format!(
            "A newer OS image is out: {} ({}). ic os update stages it.",
            answer["version"].as_str().unwrap_or("unversioned"),
            answer["digest"].as_str().unwrap_or_default()
        ));
    } else if !answer["failed"].is_null() {
        crate::ui::warn(&failed_sentence(&answer["failed"]));
    } else {
        crate::ui::quiet("This machine runs the newest OS image of its channel.");
    }
    Ok(())
}

/// `{available, version, digest, failed}`: a newer system is out when the channel's newest is not the one that runs, and
/// is offered unless it failed on this machine before; then `failed` names it (`{version, digest}`) and nothing is
/// available. Pure.
pub fn check_value(standing: &Standing, trials: &Trials) -> Value {
    let newer = standing
        .newest
        .as_ref()
        .filter(|newest| newest.digest != standing.booted.digest);
    let Some(newest) = newer else {
        return json!({ "available": false, "version": null, "digest": null, "failed": null });
    };
    if trials.failed(&newest.digest).is_some() {
        return json!({
            "available": false,
            "version": null,
            "digest": null,
            "failed": { "version": newest.version, "digest": newest.digest },
        });
    }
    json!({
        "available": true,
        "version": newest.version,
        "digest": newest.digest,
        "failed": null,
    })
}

/// What a person is told about the channel's newest image when it failed here. Pure.
fn failed_sentence(failed: &Value) -> String {
    format!(
        "The newest OS image ({}) failed its health checks on this machine, which went back to the image before it. It is \
         not staged again; the channel's next image is.",
        failed["version"].as_str().unwrap_or("unversioned")
    )
}

const NOT_RECORDED: &str =
    "the staged system was not recorded, so a failed start of it will not be remembered";

/// Keep the system just staged in the record, so the start into it can say whether it stuck. False when it is one that
/// failed here before. A record that cannot be written is said: the stage stands, and only the memory of it is lost.
fn record_staged(paths: &Paths, staged: &Image) -> bool {
    let mut trials = update_trial::read(paths);
    trials.staged(&staged.digest, Some(&staged.version), now_ms());
    if let Err(err) = update_trial::write(paths, &trials) {
        crate::ui::warn(&format!("{NOT_RECORDED}: {}", err.0));
    }
    trials.failed(&staged.digest).is_none()
}

/// How long writing down which system the next start takes may take.
const QUEUE_LIMIT: Duration = Duration::from_secs(5 * 60);

/// `ic os rollback [--apply]`.
pub fn rollback(apply: bool) -> Result<()> {
    crate::ui::note("queueing the previous system for the next boot…");
    base::tell(&json!("GoBack"), QUEUE_LIMIT)?;
    if !apply {
        crate::ui::done("The previous system runs from the next boot (ic os reboot).");
        return Ok(());
    }
    reboot::orderly()
}

/// `ic os channel <name>`: the same edition, from another channel, staged for the next boot.
pub fn channel(name: &str) -> Result<()> {
    if !valid_channel(name) {
        bail!(
            "{}",
            crate::ui::explain(
                &format!("{name:?} is not a channel name."),
                Some("a channel is a short name: lowercase letters, digits, '.', '_' and '-', starting with a letter or a digit."),
                Some("ic os channel stable"),
            )
        );
    }
    let release = super::release(&Paths::here())?;
    let Some(repository) = release["repository"]
        .as_str()
        .filter(|repository| !repository.is_empty())
    else {
        bail!(
            "{} names no repository, so there is no image to switch to.",
            Paths::here().release().display()
        );
    };
    let target = format!("{repository}:{name}");
    crate::ui::note(&format!(
        "switching to {target} and staging it for the next boot…"
    ));
    base::follow(name)?;
    match base::standing() {
        Ok(now) => {
            if let Some(staged) = now.staged {
                if !record_staged(&Paths::here(), &staged) {
                    crate::ui::warn(&format!(
                        "{target} points at {}, an image that already failed its health checks on this machine.",
                        staged.version
                    ));
                }
            }
        }
        Err(err) => crate::ui::warn(&format!("{NOT_RECORDED}: {}", err.0)),
    }
    crate::ui::done(&format!(
        "This machine follows {target} now; it runs from the next boot (ic os reboot)."
    ));
    Ok(())
}

/// A channel name, or a version: what ic puts into a release's address, `[a-z0-9][a-z0-9._-]*`, at most 128 long. Pure.
pub fn valid_channel(name: &str) -> bool {
    let mut chars = name.chars();
    chars
        .next()
        .is_some_and(|first| first.is_ascii_lowercase() || first.is_ascii_digit())
        && name.len() <= 128
        && chars
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '.' | '_' | '-'))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::os::status::fixture::{stands, system, NEWER, OLDER, RUNNING};

    /// A machine that runs [`RUNNING`], whose channel offers this digest.
    fn offered(digest: &str) -> Standing {
        Standing {
            newest: Some(system(digest)),
            ..stands(RUNNING, None, None)
        }
    }

    #[test]
    fn an_update_is_out_when_the_channels_newest_is_not_what_runs() {
        assert_eq!(
            check_value(&offered(NEWER), &Trials::default()),
            json!({
                "available": true,
                "version": "2026.10.14.0",
                "digest": NEWER,
                "failed": null
            })
        );
    }

    #[test]
    fn a_channel_never_asked_or_one_with_what_runs_is_no_update() {
        let none = json!({ "available": false, "version": null, "digest": null, "failed": null });
        let trials = Trials::default();
        assert_eq!(check_value(&offered(RUNNING), &trials), none);
        assert_eq!(check_value(&stands(RUNNING, None, None), &trials), none);
    }

    /* THE BUG THIS GUARDS (2026-12-07): the machine went back from a staged image after red starts, and the next daily run
    staged the same digest again, so the owner was asked every day to restart into it. */
    #[test]
    fn an_image_that_failed_here_is_never_offered_again_and_a_newer_one_is() {
        let mut trials = Trials::default();
        trials.staged(NEWER, Some("2026.10.14.0"), 1);
        // The machine went back: it runs the old system with the staged one as its rollback, and the channel still has it.
        let went_back = Standing {
            rollback: Some(system(NEWER)),
            ..offered(NEWER)
        };
        assert!(trials.settle(&went_back, None, 2));
        let answer = check_value(&went_back, &trials);
        assert_eq!(
            answer,
            json!({
                "available": false,
                "version": null,
                "digest": null,
                "failed": { "version": "2026.10.14.0", "digest": NEWER }
            })
        );
        assert!(failed_sentence(&answer["failed"]).contains("2026.10.14.0"));
        // The channel moves on: its next image is offered as any other.
        let next = "sha256:3333333333333333333333333333333333333333333333333333333333333333";
        assert_eq!(
            check_value(&offered(next), &trials),
            json!({ "available": true, "version": "2026.10.20.0", "digest": next, "failed": null })
        );
    }

    #[test]
    fn a_stage_is_recorded_and_one_that_failed_before_is_told_apart() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::under(dir.path());
        assert!(record_staged(&paths, &system(NEWER)));
        assert_eq!(
            update_trial::read(&paths).digests[0].state,
            update_trial::State::Staged
        );
        let mut trials = update_trial::read(&paths);
        trials.settle(&stands(OLDER, None, Some(NEWER)), None, 2);
        update_trial::write(&paths, &trials).unwrap();
        assert!(!record_staged(&paths, &system(NEWER)));
    }

    #[test]
    fn a_channel_is_a_short_name_and_nothing_a_shell_or_an_address_would_read_otherwise() {
        for good in ["stable", "beta", "2026.10", "rc-1", "a_b", "0"] {
            assert!(valid_channel(good), "{good}");
        }
        for bad in [
            "",
            "Stable",
            "-beta",
            ".x",
            "beta:latest",
            "beta/x",
            "be ta",
            "beta@sha256",
            "ü",
        ] {
            assert!(!valid_channel(bad), "{bad}");
        }
        assert!(!valid_channel(&"a".repeat(129)));
    }

    #[test]
    fn every_update_check_the_contract_shows_is_the_shape_made_here() {
        let golden: Value = serde_json::from_str(include_str!(
            "../../../../_shared/sandbox-contract/golden/intentic-os.json"
        ))
        .expect("the golden file is JSON");
        for example in golden["updateCheck"]
            .as_array()
            .expect("updateCheck examples")
        {
            let mut trials = Trials::default();
            let newest = |answer: &Value| Image {
                version: answer["version"].as_str().unwrap().to_string(),
                ..system(answer["digest"].as_str().unwrap())
            };
            // The machine runs an older system than any the examples name.
            let mut standing = stands(&format!("sha256:{}", "9".repeat(64)), None, None);
            if example["available"] == true {
                standing.newest = Some(newest(example));
            } else if example["failed"].is_object() {
                let failed = newest(&example["failed"]);
                trials.staged(&failed.digest, None, 1);
                standing.newest = Some(failed.clone());
                standing.rollback = Some(failed);
                trials.settle(&standing, None, 2);
            }
            assert_eq!(&check_value(&standing, &trials), example);
        }
    }
}
