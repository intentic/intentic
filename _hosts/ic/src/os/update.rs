use std::time::Duration;

use serde_json::{json, Value};

use super::policy::{self, Updates};
use super::update_trial::{self, Trials};
use super::{bootc, reboot, Paths};
use crate::sandbox::now_ms;
use crate::util::{bail, Result};

/* MOVING THE MACHINE BETWEEN IMAGES. bootc keeps two deployments: the one booted and one more, staged for the next boot
or kept to go back to. `ic os update` downloads a newer image of the channel this machine follows and stages it;
nothing restarts until a reboot, which `--apply` makes the orderly way (reboot.rs). `rollback` queues the other
deployment, `channel` stages the same edition from another channel. A newer image is only ever applied by a reboot
somebody asked for: the daily timer (`--scheduled`) stages, and the owner approves the reboot from the agent's card or
the desktop app.

An image that failed here is never staged again (update_trial.rs): `ic os update` asks the registry first and stops
before downloading when the channel's newest image is a digest whose boots greenboot went back from, and it records each
digest it stages so the next boot can say whether it stuck. */

/// How long asking the registry whether a newer image is out may take.
const CHECK_LIMIT: Duration = Duration::from_secs(5 * 60);
/// How long a download and stage may take: an OS image is gigabytes, on whatever link the machine has.
const STAGE_LIMIT: Duration = Duration::from_secs(2 * 60 * 60);
/// How long queueing the rollback deployment may take (nothing is downloaded).
const ROLLBACK_LIMIT: Duration = Duration::from_secs(5 * 60);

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
    // What the boots since the last run say (a staged image that did not stick is failed from now on), and whether the
    // channel's newest image is one of those: then nothing is downloaded, and the owner is not asked again.
    bootc::capture("bootc", &["upgrade", "--check"], CHECK_LIMIT)?;
    let before = bootc::status()?;
    let trials = update_trial::settled(&paths, &before, None, now_ms());
    let offered = check_value(&before, &trials);
    if !offered["failed"].is_null() {
        crate::ui::warn(&failed_sentence(&offered["failed"]));
        return Ok(());
    }
    crate::ui::note("downloading the newest OS image of this machine's channel and staging it for the next boot…");
    bootc::stream("bootc", &["upgrade"], STAGE_LIMIT)?;
    let staged = super::status::deployment(&bootc::status()?["status"]["staged"]);
    if staged.is_null() {
        crate::ui::done("This machine already runs the newest OS image; nothing was staged.");
        return Ok(());
    }
    let version = staged["version"].as_str().unwrap_or("the new image");
    if !record_staged(&paths, &staged) {
        // The channel's tag went back to a failed image between the check and the download.
        bail!(
            "bootc staged {version}, an image that already failed its health checks on this machine. Do not restart into it: \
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

/// `ic os update --check`: ask the registry, then read what bootc learned.
fn check(json: bool) -> Result<()> {
    if json {
        crate::ui::send_human_to_stderr();
    }
    bootc::capture("bootc", &["upgrade", "--check"], CHECK_LIMIT)?;
    let status = bootc::status()?;
    let mut trials = update_trial::read(&Paths::here());
    trials.settle(&status, None, now_ms());
    let answer = check_value(&status, &trials);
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

/// `{available, version, digest, failed}`: a newer image is out when bootc cached one for the booted deployment whose
/// digest is not the booted one's, and is offered unless it failed on this machine before; then `failed` names it
/// (`{version, digest}`) and nothing is available. Pure.
pub fn check_value(bootc: &Value, trials: &Trials) -> Value {
    let booted = &bootc["status"]["booted"];
    let cached = &booted["cachedUpdate"];
    let digest = cached["imageDigest"].as_str();
    let newer = digest.filter(|digest| Some(*digest) != booted["image"]["imageDigest"].as_str());
    let Some(digest) = newer else {
        return json!({ "available": false, "version": null, "digest": null, "failed": null });
    };
    if let Some(failed) = trials.failed(digest) {
        let version = cached["version"].as_str().or(failed.version.as_deref());
        return json!({
            "available": false,
            "version": null,
            "digest": null,
            "failed": { "version": version, "digest": digest },
        });
    }
    json!({
        "available": true,
        "version": cached["version"].as_str(),
        "digest": digest,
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

/// Keep the deployment just staged in the record, so the boot into it can say whether it stuck. False when it is an
/// image that failed here before. A record that cannot be written is said: the stage stands, and only the memory of
/// it is lost.
fn record_staged(paths: &Paths, staged: &Value) -> bool {
    let Some(digest) = staged["digest"].as_str() else {
        return true;
    };
    let mut trials = update_trial::read(paths);
    trials.staged(digest, staged["version"].as_str(), now_ms());
    if let Err(err) = update_trial::write(paths, &trials) {
        crate::ui::warn(&format!(
            "the staged image was not recorded, so a failed boot of it will not be remembered: {}",
            err.0
        ));
    }
    trials.failed(digest).is_none()
}

/// `ic os rollback [--apply]`.
pub fn rollback(apply: bool) -> Result<()> {
    crate::ui::note("queueing the previous OS deployment for the next boot…");
    bootc::capture("bootc", &["rollback"], ROLLBACK_LIMIT)?;
    if !apply {
        crate::ui::done("The previous OS deployment runs from the next boot (ic os reboot).");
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
                Some("a channel is an image tag: lowercase letters, digits, '.', '_' and '-', starting with a letter or a digit."),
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
    bootc::stream("bootc", &["switch", &target], STAGE_LIMIT)?;
    match bootc::status() {
        Ok(status) => {
            let staged = super::status::deployment(&status["status"]["staged"]);
            if !staged.is_null() && !record_staged(&Paths::here(), &staged) {
                crate::ui::warn(&format!(
                    "{target} points at {}, an image that already failed its health checks on this machine.",
                    staged["version"].as_str().unwrap_or("an image")
                ));
            }
        }
        Err(err) => crate::ui::warn(&format!(
            "the staged image was not recorded, so a failed boot of it will not be remembered: {}",
            err.0
        )),
    }
    crate::ui::done(&format!(
        "This machine follows {target} now; it runs from the next boot (ic os reboot)."
    ));
    Ok(())
}

/// A channel name: an image tag ic will put after the repository, `[a-z0-9][a-z0-9._-]*`, at most 128 long. Pure.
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
    use crate::os::status::fixture;

    const NEWER: &str = "sha256:2222222222222222222222222222222222222222222222222222222222222222";

    #[test]
    fn an_update_is_out_when_bootc_cached_one_unlike_what_runs() {
        assert_eq!(
            check_value(&fixture::bootc_status(), &Trials::default()),
            json!({
                "available": true,
                "version": "2026.10.14.0",
                "digest": NEWER,
                "failed": null
            })
        );
    }

    #[test]
    fn nothing_cached_or_the_same_digest_is_no_update() {
        let mut bootc = fixture::bootc_status();
        let none = json!({ "available": false, "version": null, "digest": null, "failed": null });
        let trials = Trials::default();
        bootc["status"]["booted"]["cachedUpdate"]["imageDigest"] =
            bootc["status"]["booted"]["image"]["imageDigest"].clone();
        assert_eq!(check_value(&bootc, &trials), none);
        bootc["status"]["booted"]["cachedUpdate"] = Value::Null;
        assert_eq!(check_value(&bootc, &trials), none);
        assert_eq!(check_value(&json!({}), &trials), none);
    }

    /* THE BUG THIS GUARDS (2026-12-07): greenboot went back from a staged image after red boots, and the next daily run
    staged the same digest again, so the owner was asked every day to restart into it. */
    #[test]
    fn an_image_that_failed_here_is_never_offered_again_and_a_newer_one_is() {
        let mut trials = Trials::default();
        trials.staged(NEWER, Some("2026.10.14.0"), 1);
        // The machine went back: it runs the old image with the staged one as its rollback, and the registry still
        // points the channel at it.
        let mut bootc = fixture::bootc_status();
        bootc["status"]["rollback"] = bootc["status"]["staged"].clone();
        bootc["status"]["staged"] = Value::Null;
        assert!(trials.settle(&bootc, None, 2));
        let answer = check_value(&bootc, &trials);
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
        bootc["status"]["booted"]["cachedUpdate"]["imageDigest"] = json!(next);
        bootc["status"]["booted"]["cachedUpdate"]["version"] = json!("2026.10.20.0");
        assert_eq!(
            check_value(&bootc, &trials),
            json!({ "available": true, "version": "2026.10.20.0", "digest": next, "failed": null })
        );
    }

    #[test]
    fn a_stage_is_recorded_and_one_that_failed_before_is_told_apart() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::under(dir.path());
        let staged = json!({ "version": "2026.10.14.0", "digest": NEWER });
        assert!(record_staged(&paths, &staged));
        assert_eq!(
            update_trial::read(&paths).digests[0].state,
            update_trial::State::Staged
        );
        let mut trials = update_trial::read(&paths);
        let mut bootc = fixture::bootc_status();
        bootc["status"]["rollback"] = bootc["status"]["staged"].clone();
        bootc["status"]["staged"] = Value::Null;
        trials.settle(&bootc, None, 2);
        update_trial::write(&paths, &trials).unwrap();
        assert!(!record_staged(&paths, &staged));
        // A deployment bootc names no digest for is nothing to remember.
        assert!(record_staged(
            &paths,
            &json!({ "version": null, "digest": null })
        ));
    }

    #[test]
    fn a_channel_is_a_tag_and_nothing_a_shell_or_a_registry_would_read_otherwise() {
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
            let mut bootc = fixture::bootc_status();
            let mut trials = Trials::default();
            if example["available"] == true {
                bootc["status"]["booted"]["cachedUpdate"]["version"] = example["version"].clone();
                bootc["status"]["booted"]["cachedUpdate"]["imageDigest"] =
                    example["digest"].clone();
            } else if let Some(digest) = example["failed"]["digest"].as_str() {
                bootc["status"]["booted"]["cachedUpdate"]["version"] =
                    example["failed"]["version"].clone();
                bootc["status"]["booted"]["cachedUpdate"]["imageDigest"] = json!(digest);
                // The machine runs an older image than the one that failed.
                bootc["status"]["booted"]["image"]["imageDigest"] =
                    json!(format!("sha256:{}", "9".repeat(64)));
                trials.staged(digest, None, 1);
                bootc["status"]["rollback"]["image"]["imageDigest"] = json!(digest);
                bootc["status"]["staged"] = Value::Null;
                trials.settle(&bootc, None, 2);
            } else {
                bootc["status"]["booted"]["cachedUpdate"] = Value::Null;
            }
            assert_eq!(&check_value(&bootc, &trials), example);
        }
    }
}
