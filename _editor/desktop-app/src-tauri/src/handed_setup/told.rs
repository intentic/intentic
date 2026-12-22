//! WHAT IS TOLD OF A HANDED-OVER SETUP: the card This device's page draws ([`View`]), the report the workspace's page
//! hears (windows/setup.rs), and the process both faces' rails draw (processes.rs). Never its code or its token. Pure.

use std::time::Instant;

use intentic_ic_client::{Requirement, RequirementState};
use serde::{Deserialize, Serialize};

use super::rules::{asks, parked_waiting_for, Pc};
use super::Handed;
use crate::folder_setup::Standing;
use crate::processes::{is_need_id, ProcessNeed, ProcessReport};
use crate::setup_bar::BarShown;
use crate::setup_progress::WaitingFor;
use crate::state::SessionEnd;
use crate::windows::setup::SetupReport;

/// The sentences that go to pages as they stand, in the reader's language as the main window's page gives it (setup.ts
/// `tellWords`), `{…}` where a number or an error goes. English until it has.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Words {
    /// "Step {index} of {total}".
    step_of: String,
    less_than_minute: String,
    /// "about 3 minutes", at each count of minutes from one: which form a count takes is the catalog's own rule.
    minutes: Vec<String>,
    /// "The stuck installer could not be stopped: {error}".
    pub not_stopped: String,
}

impl Default for Words {
    fn default() -> Words {
        Words {
            step_of: "Step {index} of {total}".into(),
            less_than_minute: "less than a minute".into(),
            minutes: std::iter::once("about 1 minute".to_string())
                .chain((2..=180).map(|count| format!("about {count} minutes")))
                .collect(),
            not_stopped: "The stuck installer could not be stopped: {error}".into(),
        }
    }
}

impl Words {
    fn position(&self, (index, total): (usize, usize)) -> String {
        self.step_of
            .replace("{index}", &index.to_string())
            .replace("{total}", &total.to_string())
    }

    /// An estimate past the longest count given is said as that one.
    fn remaining(&self, seconds: f64) -> String {
        if seconds < 60.0 {
            return self.less_than_minute.clone();
        }
        let minutes = (seconds / 60.0).round() as usize;
        self.minutes
            .get(minutes - 1)
            .or(self.minutes.last())
            .cloned()
            .unwrap_or_default()
    }
}

/// How a setup stands, in the words every page reads.
pub fn state_of(setup: &Handed) -> &'static str {
    match setup.record.standing {
        Standing::Waiting { .. } => "waiting",
        Standing::Stopped => "stopped",
        Standing::Failed { .. } => "failed",
        _ => "running",
    }
}

/// What a setup that waits waits for.
fn waits_for(setup: &Handed, pc: &Pc) -> WaitingFor {
    if setup.parked_for_pc() {
        parked_waiting_for(pc)
    } else {
        asks(&setup.record.requirements, setup.live.back)
    }
}

/// The card on This device's page.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub id: String,
    pub name: Option<String>,
    pub sandbox_id: Option<String>,
    pub slug: Option<String>,
    pub state: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub waiting_for: Option<WaitingFor>,
    /// Put away: only what it waits for of Windows is still said.
    pub away: bool,
    /// Waits for this PC's own setup (Docker, WSL), whose card stands beside this one.
    pub parked: bool,
    /// Its code ran out, and no fresh one could be had by itself.
    pub expired: bool,
    /// Picked up after a restart or a sign-out, and which.
    pub resuming: bool,
    pub resumed_how: Option<SessionEnd>,
    pub stopping: bool,
    pub was_stopped: bool,
    pub error: Option<String>,
    pub requirements: Vec<Requirement>,
    pub rows: Vec<RequirementState>,
    /// The requirements list is the one thing on the card to act on.
    pub requirements_shown: bool,
    /// It stopped on that list by design.
    pub awaiting_consent: bool,
    pub bar: Option<BarShown>,
    /// Whether Docker answered when it was last asked about for this setup.
    pub docker_ready: Option<bool>,
    pub log: Option<String>,
}

pub fn view_of(setup: &Handed, pc: &Pc, now: Instant) -> View {
    let live = &setup.live;
    let state = state_of(setup);
    View {
        id: setup.record.id.clone(),
        name: setup.request.name.clone(),
        sandbox_id: setup.request.sandbox_id.clone(),
        slug: setup.request.slug.clone(),
        state,
        waiting_for: (state == "waiting").then(|| waits_for(setup, pc)),
        away: live.away,
        parked: setup.parked_for_pc(),
        expired: live.expired,
        resuming: live.resuming,
        resumed_how: live.back,
        stopping: live.stopping.is_some(),
        was_stopped: live.stopping.is_some() && state != "running",
        error: live.error.clone(),
        requirements: setup.record.requirements.clone(),
        rows: live.rows.clone(),
        requirements_shown: setup.requirements_shown(),
        awaiting_consent: state != "running" && setup.stopped_by_design(),
        bar: live.bar.as_ref().map(|bar| bar.shown(now)),
        docker_ready: live.docker,
        log: setup.record.log_path.clone(),
    }
}

/// What the workspace's page hears, or none for a setup it has nothing to hear of: its card put away, or one a restart
/// left that has not started yet, or was given up before it did.
pub fn report_of(setup: &Handed, pc: &Pc, words: &Words, now: Instant) -> Option<SetupReport> {
    let live = &setup.live;
    let state = state_of(setup);
    let mut told = SetupReport {
        name: setup.request.name.clone(),
        state: state.into(),
        percent: live.bar.as_ref().map_or(0.0, |bar| bar.percent()),
        ..SetupReport::default()
    };
    if live.away || live.bar.is_none() && (live.expired || setup.coming_back()) {
        return None;
    }
    if state == "waiting" {
        told.waiting_for = Some(waits_for(setup, pc).word().into());
    }
    // Parked: no run to report from, only where the bar stood.
    let Some(bar) = live.bar.as_ref().filter(|_| !setup.parked_for_pc()) else {
        return Some(told);
    };
    let shown = bar.shown(now);
    told.position = bar.position().map(|at| words.position(at));
    told.remaining = shown.remaining_seconds.map(|left| words.remaining(left));
    told.remaining_seconds = shown.remaining_seconds;
    told.downloaded = shown.download.as_ref().map(|pull| pull.done);
    told.download_total = shown.download.as_ref().map(|pull| pull.total);
    told.step = bar.phase().map(str::to_string);
    if state == "waiting" {
        told.requirements = Some(setup.requirement_ids());
    }
    Some(told)
}

/// What can be done about a setup, by how it stands; the first is the main press.
fn actions_of(report: &SetupReport, expired: bool) -> &'static [&'static str] {
    match (report.state.as_str(), report.waiting_for.as_deref()) {
        ("running", _) => &["stop"],
        ("waiting", Some("restart")) => &["restart-now", "use-hosted", "dismiss"],
        ("waiting", Some("signOut")) => &["sign-out", "use-hosted", "dismiss"],
        ("waiting", Some("pcSetup")) => &["use-hosted", "dismiss"],
        ("waiting", _) => &["consent", "use-hosted", "dismiss"],
        ("failed", _) if expired => &["fresh-code", "use-hosted", "dismiss"],
        ("failed", _) => &["retry", "use-hosted", "dismiss"],
        ("stopped", _) => &["retry", "dismiss"],
        ("done", _) => &["open", "dismiss"],
        _ => &[],
    }
}

/// The setup as a process, from what the workspace's page hears of it.
pub fn process_of(setup: &Handed, report: &SetupReport) -> ProcessReport {
    let some = |said: &Option<String>| said.clone().filter(|said| !said.is_empty());
    let waiting = report.state == "waiting";
    let short = |said: &str, most: usize| said.chars().take(most).collect::<String>();
    let needs = setup
        .record
        .requirements
        .iter()
        .filter(|_| waiting && setup.requirements_shown());
    ProcessReport {
        subject: some(&setup.request.name),
        sandbox_id: some(&setup.request.sandbox_id),
        percent: Some(report.percent),
        position: report.position.clone(),
        remaining: report.remaining.clone(),
        step: report.step.clone(),
        waiting_for: report.waiting_for.clone(),
        failure: some(&setup.live.error)
            .filter(|_| report.state == "failed")
            .map(|said| short(&said, 600)),
        needs: needs
            .filter(|asked| is_need_id(&asked.id) && !asked.title.is_empty())
            .map(|asked| ProcessNeed {
                id: asked.id.clone(),
                label: short(&asked.title, 200),
                detail: Some(short(&asked.problem, 600)).filter(|said| !said.is_empty()),
                actions: Vec::new(),
            })
            .collect(),
        actions: actions_of(report, setup.live.expired)
            .iter()
            .map(|act| (*act).to_string())
            .collect(),
        at: None,
        ..ProcessReport::of(
            "sandbox-setup",
            setup.record.id.trim_start_matches(super::PREFIX),
            &report.state,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn told(state: &str, waiting_for: Option<&str>) -> SetupReport {
        SetupReport {
            state: state.into(),
            percent: 40.0,
            waiting_for: waiting_for.map(str::to_string),
            ..SetupReport::default()
        }
    }

    fn shop() -> Handed {
        let args = crate::setup_link::SetupArgs {
            sandbox_id: Some("sbx_7".into()),
            name: Some("shop".into()),
            ..super::super::tests::args("c")
        };
        Handed::new(args)
    }

    #[test]
    fn it_is_the_sandbox_it_makes_running_with_its_stop() {
        let report = SetupReport {
            position: Some("Step 4 of 10".into()),
            step: Some("pulling-image".into()),
            ..told("running", None)
        };
        let process = process_of(&shop(), &report);
        assert_eq!(process.id, "sandbox-setup:sbx_7");
        assert_eq!(process.kind, "sandbox-setup");
        assert_eq!(process.state, "running");
        assert_eq!(process.subject.as_deref(), Some("shop"));
        assert_eq!(process.sandbox_id.as_deref(), Some("sbx_7"));
        assert_eq!(process.percent, Some(40.0));
        assert_eq!(process.position.as_deref(), Some("Step 4 of 10"));
        assert_eq!(process.actions, ["stop"]);
        let unnamed = Handed::new(super::super::tests::args("c"));
        assert_eq!(process_of(&unnamed, &report).id, "sandbox-setup:here");
    }

    #[test]
    fn it_asks_what_its_card_asks_the_requirements_as_needs_a_machine_of_ours_beside() {
        let mut setup = shop();
        setup.record.requirements = vec![Requirement {
            id: "wsl".into(),
            title: "Windows Subsystem for Linux".into(),
            problem: "Not installed".into(),
            action: "fixElevated".into(),
            ..Requirement::default()
        }];
        let process = process_of(&setup, &told("waiting", Some("consent")));
        assert_eq!(process.waiting_for.as_deref(), Some("consent"));
        assert_eq!(process.actions, ["consent", "use-hosted", "dismiss"]);
        assert_eq!(process.needs.len(), 1);
        assert_eq!(process.needs[0].label, "Windows Subsystem for Linux");
        assert_eq!(process.needs[0].detail.as_deref(), Some("Not installed"));
        let restart = process_of(&setup, &told("waiting", Some("restart")));
        assert_eq!(restart.actions[0], "restart-now");
        let pc = process_of(&setup, &told("waiting", Some("pcSetup")));
        assert_eq!(pc.actions, ["use-hosted", "dismiss"]);
    }

    #[test]
    fn it_says_why_it_failed_and_a_code_that_ran_out_is_answered_with_a_fresh_one() {
        let mut setup = shop();
        setup.live.error = Some("Docker would not start".into());
        let failed = process_of(&setup, &told("failed", None));
        assert_eq!(failed.failure.as_deref(), Some("Docker would not start"));
        assert_eq!(failed.actions, ["retry", "use-hosted", "dismiss"]);
        setup.live.expired = true;
        let expired = process_of(&setup, &told("failed", None));
        assert_eq!(expired.actions[0], "fresh-code");
    }

    #[test]
    fn it_is_done_with_its_open() {
        let done = process_of(&shop(), &told("done", None));
        assert_eq!(done.actions, ["open", "dismiss"]);
    }

    #[test]
    fn the_estimate_is_said_in_the_counts_the_page_gave() {
        let words = Words::default();
        assert_eq!(words.remaining(59.0), "less than a minute");
        assert_eq!(words.remaining(60.0), "about 1 minute");
        assert_eq!(words.remaining(200.0), "about 3 minutes");
        assert_eq!(words.remaining(90_000.0), "about 180 minutes");
        assert_eq!(words.position((4, 10)), "Step 4 of 10");
    }
}
