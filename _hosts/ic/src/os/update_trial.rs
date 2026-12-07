use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::Paths;
use crate::util::Result;

/* WHICH OS IMAGES HAVE PROVED THEMSELVES ON THIS MACHINE (2026-12-07). bootc stages whatever the channel's tag points at,
and greenboot sends a boot that keeps failing its health checks back to the deployment before it, but neither remembers
which image failed. So the next daily `ic os update` staged the same digest again, and the owner was asked every day to
restart into an image that had already failed here. ic now keeps each digest it staged, in /var, which every deployment
shares, so a rollback cannot take the record back with it. A digest is in one of four states:

  staged        `ic os update` or `ic os channel` put it in place for the next boot
  trial         this machine booted it, and no boot of it has come out green yet
  promoted      a boot of it came out green (`ic os health`, greenboot's required check)
  trial-failed  it was staged or on trial, and the machine now runs another deployment with it as the rollback: greenboot
                (or the boot loader's counter under it) went back, or it never booted far enough to say anything

A failed digest is never staged again and `--check` never offers it. A newer image on the channel is offered as usual.
The rules are one pure function of the record and bootc's status (`settle`). `ic os health` runs it at every boot, and
`ic os update` before it downloads anything, and both write what it found. `ic os status` and `--check` run it without
writing, so they agree with the record whichever of them ran last. */

/// The record of each digest ic staged.
fn record(paths: &Paths) -> PathBuf {
    paths.at("/var/lib/intentic-os/update-trials.json")
}

/// The most digests the record keeps: one a day for a month, far more than a machine stages.
const KEPT: usize = 32;

/// Where one staged image has got to.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum State {
    Staged,
    Trial,
    Promoted,
    TrialFailed,
}

/// One digest and where it has got to.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub digest: String,
    #[serde(default)]
    pub version: Option<String>,
    pub state: State,
    /// When it entered `state`, in ms since the epoch.
    pub at: u64,
}

/// Every digest ic staged on this machine, newest change last.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Trials {
    #[serde(default)]
    pub digests: Vec<Entry>,
}

/// The record on this machine; empty when there is none or it does not read (a lost record forgets failures, and the
/// worst that does is offer a failed image once more).
pub fn read(paths: &Paths) -> Trials {
    super::read_json(&record(paths))
        .and_then(|value| serde_json::from_value(value).ok())
        .unwrap_or_default()
}

pub fn write(paths: &Paths, trials: &Trials) -> Result<()> {
    let body = serde_json::to_string(trials)?;
    super::write_atomic(&record(paths), format!("{body}\n").as_bytes())
}

/// The digest of one of bootc's deployments (`status.booted|staged|rollback`). Pure.
fn digest_of(deployment: &Value) -> Option<&str> {
    deployment["image"]["imageDigest"]
        .as_str()
        .filter(|digest| !digest.is_empty())
}

impl Trials {
    fn entry(&self, digest: &str) -> Option<&Entry> {
        self.digests.iter().find(|entry| entry.digest == digest)
    }

    /// The version `digest` was staged as, when the registry said.
    pub fn version(&self, digest: &str) -> Option<&str> {
        self.entry(digest)
            .and_then(|entry| entry.version.as_deref())
    }

    /// The digest's entry when it failed on this machine.
    pub fn failed(&self, digest: &str) -> Option<&Entry> {
        self.entry(digest)
            .filter(|entry| entry.state == State::TrialFailed)
    }

    /// Put `digest` in `state` as of `now`, keeping a version it was known by when none is given now.
    fn set(&mut self, digest: &str, version: Option<&str>, state: State, now: u64) {
        let version = version
            .map(str::to_string)
            .or_else(|| self.entry(digest).and_then(|entry| entry.version.clone()));
        self.digests.retain(|entry| entry.digest != digest);
        self.digests.push(Entry {
            digest: digest.to_string(),
            version,
            state,
            at: now,
        });
        if self.digests.len() > KEPT {
            self.digests.drain(..self.digests.len() - KEPT);
        }
    }

    /// `digest` was just staged for the next boot. Only one image waits for a boot at a time, so an older stage it
    /// replaced never booted and is forgotten. A digest that failed here stays failed: staging it again (the channel's
    /// tag moved back between the check and the download) proves nothing. Pure.
    pub fn staged(&mut self, digest: &str, version: Option<&str>, now: u64) {
        self.digests
            .retain(|entry| entry.state != State::Staged || entry.digest == digest);
        if self.failed(digest).is_none() {
            self.set(digest, version, State::Staged, now);
        }
    }

    /// What `bootc status --json` and this boot's verdict (None when there is none yet) say about each digest: the one
    /// booted is on trial, or promoted once a boot of it is green; one staged or on trial that is now the rollback while
    /// another runs did not stick; a stage that is no longer anywhere was discarded. Nothing changes when bootc named
    /// no booted image. Whether anything changed. Pure.
    pub fn settle(&mut self, bootc: &Value, green: Option<bool>, now: u64) -> bool {
        let status = &bootc["status"];
        let Some(booted) = digest_of(&status["booted"]) else {
            return false;
        };
        let staged = digest_of(&status["staged"]);
        let rollback = digest_of(&status["rollback"]);
        let mut changes: Vec<(String, State)> = Vec::new();
        let mut gone: Vec<String> = Vec::new();
        for entry in &self.digests {
            let digest = entry.digest.as_str();
            let next = if digest == booted {
                if green == Some(true) {
                    State::Promoted
                } else if entry.state == State::Staged {
                    State::Trial
                } else {
                    entry.state
                }
            } else if Some(digest) == rollback && Some(digest) != staged {
                match entry.state {
                    State::Staged | State::Trial => State::TrialFailed,
                    state => state,
                }
            } else {
                if entry.state == State::Staged && Some(digest) != staged {
                    gone.push(entry.digest.clone());
                }
                entry.state
            };
            if next != entry.state {
                changes.push((entry.digest.clone(), next));
            }
        }
        let changed = !changes.is_empty() || !gone.is_empty();
        self.digests.retain(|entry| !gone.contains(&entry.digest));
        for (digest, state) in changes {
            self.set(&digest, None, state, now);
        }
        changed
    }

    /// The failure to show: the latest digest that failed here, unless an image was promoted since, which leaves it
    /// behind. Pure.
    pub fn shown_failure(&self) -> Option<&Entry> {
        let failed = self
            .digests
            .iter()
            .filter(|entry| entry.state == State::TrialFailed)
            .max_by_key(|entry| entry.at)?;
        let promoted_since = self
            .digests
            .iter()
            .any(|entry| entry.state == State::Promoted && entry.at > failed.at);
        (!promoted_since).then_some(failed)
    }
}

/// `{version, digest, at}` of a failure, as status shows it. Pure.
pub fn failure_value(entry: &Entry) -> Value {
    json!({ "version": entry.version, "digest": entry.digest, "at": entry.at })
}

/// The record settled against what bootc says now and written when that changed it; a record that cannot be written is
/// said and still returned, settled, so this run acts on it.
pub fn settled(paths: &Paths, bootc: &Value, green: Option<bool>, now: u64) -> Trials {
    let mut trials = read(paths);
    if trials.settle(bootc, green, now) {
        if let Err(err) = write(paths, &trials) {
            crate::ui::warn(&format!(
                "what this boot says about the OS image was not kept: {}",
                err.0
            ));
        }
    }
    trials
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::os::status::fixture;

    const A: &str = "sha256:0000000000000000000000000000000000000000000000000000000000000000";
    const B: &str = "sha256:1111111111111111111111111111111111111111111111111111111111111111";
    const C: &str = "sha256:2222222222222222222222222222222222222222222222222222222222222222";

    /// bootc's status with these digests booted, staged and kept for rollback (None for no such deployment).
    fn bootc(booted: &str, staged: Option<&str>, rollback: Option<&str>) -> Value {
        let mut status = fixture::bootc_status();
        let set = |status: &mut Value, key: &str, digest: Option<&str>| match digest {
            Some(digest) => status["status"][key]["image"]["imageDigest"] = json!(digest),
            None => status["status"][key] = Value::Null,
        };
        set(&mut status, "booted", Some(booted));
        set(&mut status, "staged", staged);
        set(&mut status, "rollback", rollback);
        status
    }

    fn state(trials: &Trials, digest: &str) -> Option<State> {
        trials.entry(digest).map(|entry| entry.state)
    }

    #[test]
    fn an_image_goes_from_staged_to_trial_to_promoted_by_its_boots() {
        let mut trials = Trials::default();
        trials.staged(B, Some("2026.10.13.0"), 1);
        // Not rebooted yet: still waiting.
        assert!(!trials.settle(&bootc(A, Some(B), None), None, 2));
        assert_eq!(state(&trials, B), Some(State::Staged));
        // Booted, no verdict yet, then a red one: on trial, as greenboot tries it again.
        assert!(trials.settle(&bootc(B, None, Some(A)), None, 3));
        assert_eq!(state(&trials, B), Some(State::Trial));
        assert!(!trials.settle(&bootc(B, None, Some(A)), Some(false), 4));
        assert_eq!(state(&trials, B), Some(State::Trial));
        assert!(trials.settle(&bootc(B, None, Some(A)), Some(true), 5));
        assert_eq!(trials.entry(B).unwrap().state, State::Promoted);
        assert_eq!(trials.entry(B).unwrap().at, 5);
        assert_eq!(
            trials.entry(B).unwrap().version.as_deref(),
            Some("2026.10.13.0")
        );
        // Going back to A on purpose later leaves a promoted image promoted.
        assert!(!trials.settle(&bootc(A, None, Some(B)), Some(true), 6));
        assert_eq!(state(&trials, B), Some(State::Promoted));
        assert_eq!(trials.shown_failure(), None);
    }

    #[test]
    fn an_image_the_machine_went_back_from_failed_whether_it_booted_or_not() {
        // greenboot's rollback after red boots: the old deployment runs with the trial one as its rollback.
        let mut trials = Trials::default();
        trials.staged(B, Some("2026.10.13.0"), 1);
        trials.settle(&bootc(B, None, Some(A)), Some(false), 2);
        assert!(trials.settle(&bootc(A, None, Some(B)), None, 3));
        assert_eq!(state(&trials, B), Some(State::TrialFailed));
        assert!(trials.failed(B).is_some());
        assert_eq!(trials.shown_failure().map(|entry| entry.at), Some(3));
        // One that never booted far enough to run anything of ic's is still staged when the old one comes back.
        let mut early = Trials::default();
        early.staged(B, None, 1);
        assert!(early.settle(&bootc(A, None, Some(B)), Some(true), 2));
        assert_eq!(state(&early, B), Some(State::TrialFailed));
        // The booted image proving itself is no reason to forgive the one that failed.
        assert_eq!(state(&early, A), None);
    }

    #[test]
    fn a_failed_digest_stays_failed_and_a_newer_one_moves_on_normally() {
        let mut trials = Trials::default();
        trials.staged(B, None, 1);
        trials.settle(&bootc(A, None, Some(B)), None, 2);
        // The tag moved back to B between a check and a download: staging it again does not clear the failure.
        trials.staged(B, None, 3);
        assert_eq!(state(&trials, B), Some(State::TrialFailed));
        assert!(!trials.settle(&bootc(A, Some(B), None), None, 4));
        assert_eq!(state(&trials, B), Some(State::TrialFailed));
        // The channel's next image is staged, booted and proves itself: the old failure is left behind.
        trials.staged(C, Some("2026.10.20.0"), 5);
        assert_eq!(state(&trials, C), Some(State::Staged));
        assert_eq!(
            trials.shown_failure().map(|entry| entry.digest.as_str()),
            Some(B)
        );
        trials.settle(&bootc(C, None, Some(A)), Some(true), 6);
        assert_eq!(state(&trials, C), Some(State::Promoted));
        assert_eq!(state(&trials, B), Some(State::TrialFailed));
        assert_eq!(trials.shown_failure(), None);
    }

    #[test]
    fn a_replaced_or_discarded_stage_is_forgotten_and_an_unanswered_bootc_changes_nothing() {
        let mut trials = Trials::default();
        trials.staged(B, None, 1);
        trials.staged(C, None, 2);
        assert_eq!(state(&trials, B), None);
        // The stage was dropped outside ic: nothing is staged, booted or kept as C.
        assert!(trials.settle(&bootc(A, None, None), None, 3));
        assert_eq!(state(&trials, C), None);
        trials.staged(C, None, 4);
        assert!(!trials.settle(&Value::Null, Some(true), 5));
        assert!(!trials.settle(
            &json!({"status": {"booted": {"image": null}}}),
            Some(true),
            5
        ));
        assert_eq!(state(&trials, C), Some(State::Staged));
    }

    #[test]
    fn the_record_survives_a_round_trip_and_keeps_only_the_latest() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::under(dir.path());
        assert_eq!(read(&paths), Trials::default());
        let mut trials = Trials::default();
        for at in 0..(KEPT as u64 + 5) {
            let digest = format!("sha256:{at:064}");
            trials.staged(&digest, None, at);
            trials.settle(&bootc(&digest, None, None), Some(true), at);
        }
        assert_eq!(trials.digests.len(), KEPT);
        assert_eq!(trials.digests[0].at, 5);
        write(&paths, &trials).unwrap();
        assert_eq!(read(&paths), trials);
        let text =
            std::fs::read_to_string(dir.path().join("var/lib/intentic-os/update-trials.json"))
                .unwrap();
        assert!(text.contains("\"state\":\"promoted\""), "{text}");
        let failed: Trials = serde_json::from_value(
            json!({"digests": [{"digest": B, "state": "trial-failed", "at": 9}]}),
        )
        .unwrap();
        assert_eq!(
            failure_value(failed.shown_failure().unwrap()),
            json!({"version": null, "digest": B, "at": 9})
        );
    }

    #[test]
    fn settled_writes_only_what_changed() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::under(dir.path());
        let mut trials = Trials::default();
        trials.staged(B, None, 1);
        write(&paths, &trials).unwrap();
        let after = settled(&paths, &bootc(A, None, Some(B)), None, 2);
        assert_eq!(state(&after, B), Some(State::TrialFailed));
        assert_eq!(read(&paths), after);
    }
}
