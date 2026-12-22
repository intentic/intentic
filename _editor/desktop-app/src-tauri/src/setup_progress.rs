//! A SETUP'S OWN LINES, FOLDED (2026-10-21, out of the one-per-computer sandbox's supervisor): the steps, downloads and
//! requirements a run says, into a step, a percent that never falls, what the setup asks for and why it stopped. A
//! folder's own setup reads its run with it (folder_setup.rs), and a handed-over one through the clock laid over it
//! (setup_bar.rs), whichever window is open, since no window need be there. Pure.

use std::collections::BTreeMap;

use intentic_ic_client::{setup_plan, Event, Line, Requirement, SetupInput, SetupStep, StopReader};
use serde::{Deserialize, Serialize};

use crate::scripts::Stream;

/// What a setup stopped on a question waits for: the reader's go-ahead, or a session Windows has to end (desktop.ts
/// `SetupWaitingFor`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum WaitingFor {
    Consent,
    Restart,
    SignOut,
    /// This PC's own setup (Docker, WSL): a setup handed over carries on by itself once that is done (handed_setup.rs).
    PcSetup,
}

impl WaitingFor {
    /// The word a page reads it as.
    pub fn word(self) -> &'static str {
        match self {
            WaitingFor::Consent => "consent",
            WaitingFor::Restart => "restart",
            WaitingFor::SignOut => "signOut",
            WaitingFor::PcSetup => "pcSetup",
        }
    }
}

/// A command's last word, only where stderr says outright that the command failed.
pub fn command_failure(stream: Stream, text: &str) -> Option<&str> {
    let failure = text.trim().strip_prefix("Command failed,")?.trim();
    (stream == Stream::Stderr && !failure.is_empty()).then_some(failure)
}

/// The requirement the agent's bootstrap says when security software will not let `intentic-machine` onto this
/// computer (scripts-kit/agent-fetch.ps1 `Stop-IntenticAgentRefused`): something only the reader, or whoever manages
/// their antivirus, can do, whatever run it came up in (agent_install.rs holds it as this computer's one process).
pub const BLOCKED: &str = "security-software";

/// That requirement, among a run's. Pure.
pub fn blocked(requirements: &[Requirement]) -> Option<&Requirement> {
    requirements
        .iter()
        .find(|requirement| requirement.id == BLOCKED)
}

/// Why the run stopped, in the requirement's own words: what was refused, then what to ask for. Within the 600
/// characters a process's failure carries (processReport.ts). Pure.
pub fn blocked_words(requirement: &Requirement) -> Option<String> {
    let said = |text: &'_ str| Some(text.trim().to_string()).filter(|said| !said.is_empty());
    let words = match (said(&requirement.problem), said(&requirement.remedy)) {
        (Some(problem), Some(remedy)) => format!("{problem}\n\n{remedy}"),
        (Some(only), None) | (None, Some(only)) => only,
        (None, None) => said(&requirement.title)?,
    };
    Some(words.chars().take(600).collect())
}

/// A setup's run, as its lines arrive: where it is, what it says, how far, what it asks for and why it stopped. A
/// folder's setup installs no Docker and always syncs.
#[derive(Debug, Clone, PartialEq)]
pub struct Progress {
    pub(crate) plan: Vec<SetupStep>,
    pub(crate) index: Option<usize>,
    /// How far through the running step its download is, 0 to 1: ic's bytes when it counts them, else docker's layers.
    inside: f32,
    pub(crate) layers: BTreeMap<String, f32>,
    pub phase: Option<String>,
    pub step: Option<String>,
    /// Never falls, and never reaches 100 before the run says it is done.
    pub percent: u8,
    pub requirements: Vec<Requirement>,
    command_failure: Option<String>,
    stopped: StopReader,
    /// The run said its folder's sync did not finish: the sandbox is made, and no pairing for the folder is coming.
    pub sync_unfinished: bool,
}

/// The bytes of a pull take its step this far; Docker loading the image is what is left (sandbox-run's setup-progress.ts
/// `DOWNLOAD_CAP`).
const DOWNLOAD_CAP: f32 = 0.9;

/// The setup's plan with Docker already here.
pub fn plan(image_ready: bool) -> Vec<SetupStep> {
    setup_plan(SetupInput {
        windows: cfg!(windows),
        docker_ready: true,
        syncing: true,
        image_ready,
    })
}

impl Progress {
    pub fn new(image_ready: bool) -> Progress {
        Progress::on(plan(image_ready))
    }

    /// A run about to go through `plan`.
    pub fn on(plan: Vec<SetupStep>) -> Progress {
        Progress {
            plan,
            index: None,
            inside: 0.0,
            layers: BTreeMap::new(),
            phase: None,
            step: None,
            percent: 0,
            requirements: Vec::new(),
            command_failure: None,
            stopped: StopReader::default(),
            sync_unfinished: false,
        }
    }

    /// One line of the run folded in; true when what the card shows changed.
    pub fn hear(&mut self, stream: Stream, line: &Line) -> bool {
        let before = (self.phase.clone(), self.step.clone(), self.percent);
        match &line.event {
            Some(Event::Step {
                phase,
                weight,
                said,
            }) => {
                // A phase the plan does not know is narration, and one already passed is no step back.
                if let Some(at) = self.plan.iter().position(|step| step.phase.id() == phase) {
                    if self.index.is_none_or(|index| at > index) {
                        self.index = Some(at);
                        self.inside = 0.0;
                        self.layers.clear();
                        self.phase = Some(phase.clone());
                        if let Some(weight) = weight {
                            self.plan[at].weight = *weight;
                        }
                    }
                }
                if !said.is_empty() {
                    self.step = Some(said.clone());
                }
                // A step after a command that said it failed: the setup went on after all, as it did after a stop.
                self.command_failure = None;
            }
            Some(Event::Bytes { done, total, .. }) if *total > 0 => {
                self.inside = DOWNLOAD_CAP * (*done as f32 / *total as f32).min(1.0);
            }
            // Docker's own pull after ic's bytes means what was fetched ahead could not be used: its layers are the
            // progress now.
            Some(Event::Layer { id, share, .. }) => {
                self.layers.insert(id.clone(), *share);
                self.inside = self.layers.values().sum::<f32>() / self.layers.len() as f32;
            }
            Some(Event::Requirement(requirement)) if !requirement.id.is_empty() => {
                self.requirements.retain(|held| held.id != requirement.id);
                self.requirements.push(requirement.clone());
                return true;
            }
            Some(Event::Unfinished { .. }) => {
                self.sync_unfinished = true;
                return false;
            }
            _ => {}
        }
        match command_failure(stream, &line.text) {
            Some(failure) => self.command_failure = Some(failure.to_string()),
            None => self.stopped.hear(line, stream == Stream::Stderr),
        }
        self.percent = self.percent.max(self.percent_now());
        before != (self.phase.clone(), self.step.clone(), self.percent)
    }

    pub(crate) fn total(&self) -> u32 {
        self.plan.iter().map(|step| step.weight).sum()
    }

    /// The plan's weight behind the run, the running step counted by its download where it has one; none before the run
    /// has said where it is.
    fn behind(&self) -> Option<f32> {
        let index = self.index?;
        let passed: u32 = self.plan[..index].iter().map(|step| step.weight).sum();
        Some(passed as f32 + self.plan[index].weight as f32 * self.inside)
    }

    fn percent_now(&self) -> u8 {
        match self.behind() {
            Some(behind) => ((behind / self.total().max(1) as f32 * 100.0) as u8).min(99),
            None => self.percent,
        }
    }

    /// Roughly how many seconds the run has left, by the plan's weights. The whole plan before the run has said where it
    /// is.
    pub fn seconds_left(&self) -> Option<u32> {
        let left = self.total() as f32 - self.behind().unwrap_or(0.0);
        Some(left.max(0.0).round() as u32)
    }

    /// Why the run stopped, in its own words: security software refusing the machine agent, else a command that said it
    /// failed, else ic's stop, else the last thing it said on stderr.
    pub fn reason(&self) -> Option<String> {
        self.blocked()
            .or_else(|| self.command_failure.clone())
            .or_else(|| self.stopped.why())
    }

    /// What it heard of security software refusing the machine agent, in the requirement's words ([`blocked_words`]).
    pub fn blocked(&self) -> Option<String> {
        blocked(&self.requirements).and_then(blocked_words)
    }
}

/// What a designed stop waits for (exit 3: a yes nobody could give in a terminal; exit 4: a restart or a sign-out),
/// read as a handed-over setup's card reads it (handed_setup/rules.rs `asks`); none for any other exit.
pub fn waiting_for(code: Option<i32>, requirements: &[Requirement]) -> Option<WaitingFor> {
    let code = code.filter(|code| *code == 3 || *code == 4)?;
    let asks = |action: &str| {
        requirements
            .iter()
            .any(|requirement| requirement.action == action)
    };
    Some(if asks("restart") {
        WaitingFor::Restart
    } else if asks("signOut") {
        WaitingFor::SignOut
    } else if code == 4 {
        WaitingFor::Restart
    } else {
        WaitingFor::Consent
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /* THE SETUP'S LINES. */

    fn hear(progress: &mut Progress, said: &str) -> bool {
        progress.hear(Stream::Stdout, &Line::read(said))
    }

    fn fail(progress: &mut Progress, said: &str) {
        progress.hear(Stream::Stderr, &Line::read(said));
    }

    #[test]
    fn a_commands_last_word_is_read_only_where_stderr_says_outright_that_it_failed() {
        let reported = r"Command failed, intentic-launch.exe did not answer within 10000ms. Details: C:\Users\radar\machine.log";
        assert_eq!(
            command_failure(Stream::Stderr, reported),
            Some(
                r"intentic-launch.exe did not answer within 10000ms. Details: C:\Users\radar\machine.log"
            )
        );
        assert_eq!(command_failure(Stream::Stdout, reported), None);
        assert_eq!(
            command_failure(Stream::Stderr, "enrolling: retrying (1/5)"),
            None
        );
        assert_eq!(command_failure(Stream::Stderr, "Command failed,"), None);
    }

    #[test]
    fn the_time_left_is_what_the_plan_has_not_run_yet() {
        // Linux, the image already here: 5 + 15 + 10 + 5 + 2 + 25 + 40 + 46 + 8 + 13 seconds.
        let mut progress = Progress::new(true);
        assert_eq!(progress.seconds_left(), Some(169));
        hear(
            &mut progress,
            "intentic: [checking-docker] Docker is running",
        );
        assert_eq!(progress.seconds_left(), Some(169));
        hear(&mut progress, "intentic: [starting-sandbox] starting");
        assert_eq!(progress.seconds_left(), Some(25 + 40 + 46 + 8 + 13));
        // A pull's layers count inside its own step.
        let mut pulling = Progress::new(false);
        hear(&mut pulling, "intentic: [pulling-image] downloading");
        let before = pulling.seconds_left().expect("left");
        hear(&mut pulling, "a1b2c3d4e5f6: Pull complete");
        assert_eq!(pulling.seconds_left(), Some(before - 240));
    }

    #[test]
    fn the_bar_moves_forward_by_the_plan_and_never_back() {
        let mut progress = Progress::new(false);
        assert!(hear(
            &mut progress,
            "intentic: [checking-docker] Docker is running"
        ));
        let checked = progress.percent;
        assert!(hear(&mut progress, "intentic: [pulling-image] downloading"));
        let pulling = progress.percent;
        assert!(pulling > checked);
        assert!(hear(&mut progress, "abcdef123456: Extracting"));
        assert!(
            progress.percent > pulling,
            "the pull's own progress moves the bar"
        );
        // A phase already passed is narration: the phase stays, the bar does not fall.
        let at = progress.percent;
        hear(&mut progress, "intentic: [preflight] again");
        assert_eq!(
            (progress.phase.as_deref(), progress.step.as_deref()),
            (Some("pulling-image"), Some("again"))
        );
        assert_eq!(progress.percent, at);
        hear(&mut progress, "intentic: [connecting-machine] connecting");
        assert!(progress.percent < 100, "only the exit says it is done");
        // Unknown output says nothing.
        assert!(!hear(&mut progress, "some narration"));
    }

    #[test]
    fn an_image_already_here_weighs_almost_nothing() {
        let mut fresh = Progress::new(false);
        let mut kept = Progress::new(true);
        for progress in [&mut fresh, &mut kept] {
            hear(progress, "intentic: [starting-sandbox] starting");
        }
        assert!(fresh.percent > kept.percent);
    }

    #[test]
    fn a_failure_is_said_in_the_runs_own_words() {
        let mut progress = Progress::new(true);
        fail(&mut progress, "warning: something");
        fail(
            &mut progress,
            "Command failed, the platform refused the setup code.",
        );
        fail(&mut progress, "! trailing noise");
        assert_eq!(
            progress.reason().as_deref(),
            Some("the platform refused the setup code.")
        );
        // A step after it: the setup went on, and the failure is not its last word.
        hear(&mut progress, "intentic: [verifying] checking");
        assert_eq!(progress.reason().as_deref(), Some("! trailing noise"));
        assert_eq!(Progress::new(true).reason(), None);
    }

    /// The bytes ic counts move the bar inside the image's step (the folder's card stood still through them until
    /// 2026-12-21).
    #[test]
    fn the_bytes_of_the_download_move_the_bar() {
        let mut progress = Progress::new(false);
        hear(&mut progress, "intentic: [pulling-image] downloading");
        let (before, left) = (progress.percent, progress.seconds_left().expect("left"));
        assert!(hear(
            &mut progress,
            r#"{"event":"bytes","done":500,"total":1000,"said":"downloading","text":"      downloading"}"#
        ));
        assert!(progress.percent > before);
        // Half of the bytes is half of what the bytes are of the step.
        assert_eq!(progress.seconds_left(), Some(left - 108));
        // Docker's own pull after them: its layers are the progress, and the bar does not fall back to them.
        let at = progress.percent;
        assert!(!hear(
            &mut progress,
            "a1b2c3d4e5f6: Downloading [>  ] 1MB/80MB"
        ));
        assert_eq!(progress.percent, at);
    }

    #[test]
    fn a_step_weighs_what_ic_says_it_does() {
        let mut progress = Progress::new(false);
        let before = progress.seconds_left().expect("left");
        hear(
            &mut progress,
            r#"{"event":"step","phase":"pulling-image","weight":2,"said":"using the image already here.","text":"intentic: [pulling-image] using the image already here."}"#,
        );
        assert!(progress.seconds_left().expect("left") < before - 200);
    }

    #[test]
    fn security_software_refusing_the_agent_is_why_the_run_stopped() {
        let mut progress = Progress::new(true);
        assert_eq!(progress.blocked(), None);
        assert!(hear(
            &mut progress,
            r#"intentic-requirement: {"id":"security-software","title":"Bitdefender Endpoint Security Tools is blocking intentic-machine.exe","problem":"Windows refused to save intentic-machine.exe.","remedy":"Ask your IT to allow C:\\Users\\Ada\\.intentic\\machine\\bin, then try again.","action":"user","detail":"Please allow Intentic on this PC."}"#
        ));
        // The stop block's last line is its `fix:`: the requirement says why, not that.
        fail(
            &mut progress,
            "   fix:     Ask your IT to allow it, then try again.",
        );
        let words = "Windows refused to save intentic-machine.exe.\n\nAsk your IT to allow C:\\Users\\Ada\\.intentic\\machine\\bin, then try again.";
        assert_eq!(progress.blocked().as_deref(), Some(words));
        assert_eq!(progress.reason().as_deref(), Some(words));
        // Words past what a process's failure carries are cut there.
        let silent = Requirement {
            id: BLOCKED.into(),
            ..Requirement::default()
        };
        assert_eq!(blocked_words(&silent), None);
        let long = Requirement {
            problem: "x".repeat(700),
            ..silent
        };
        assert_eq!(
            blocked_words(&long).map(|said| said.chars().count()),
            Some(600)
        );
    }

    #[test]
    fn a_designed_stop_waits_for_what_its_requirements_ask() {
        let mut progress = Progress::new(true);
        assert!(hear(
            &mut progress,
            r#"intentic-requirement: {"id":"wsl-features","title":"Turn on WSL","action":"fixElevated"}"#
        ));
        assert!(!hear(
            &mut progress,
            r#"intentic-requirement: {"title":"no id"}"#
        ));
        assert_eq!(progress.requirements.len(), 1);
        assert_eq!(
            waiting_for(Some(3), &progress.requirements),
            Some(WaitingFor::Consent)
        );
        hear(
            &mut progress,
            r#"intentic-requirement: {"id":"reboot","action":"restart"}"#,
        );
        assert_eq!(
            waiting_for(Some(3), &progress.requirements),
            Some(WaitingFor::Restart)
        );
        let sign_out = [Requirement {
            id: "docker-users".into(),
            action: "signOut".into(),
            ..Requirement::default()
        }];
        assert_eq!(waiting_for(Some(4), &sign_out), Some(WaitingFor::SignOut));
        assert_eq!(waiting_for(Some(4), &[]), Some(WaitingFor::Restart));
        assert_eq!(waiting_for(Some(1), &sign_out), None);
        assert_eq!(waiting_for(None, &sign_out), None);
    }

    #[test]
    fn a_folder_sync_that_did_not_finish_is_heard_and_is_not_the_runs_failure() {
        let mut progress = Progress::new(true);
        fail(
            &mut progress,
            r#"{"event":"unfinished","part":"folder-sync","said":"folder sync didn't finish.","text":"intentic: folder sync didn't finish."}"#,
        );
        assert!(progress.sync_unfinished);
        assert_eq!(progress.reason(), None);
        assert!(!Progress::new(true).sync_unfinished);
    }

    /* THE DECISION. */
}
