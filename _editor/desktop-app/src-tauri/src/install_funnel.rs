//! WHERE A HANDED-OVER SETUP'S TIME GOES, as the funnel hears it (`desktop_install_*`): how long each step of the plan
//! ran (folder_setup.rs `StepClock`, the one step clock both kinds of setup are timed by), how long each requirement row
//! ran and how much of that it sat waiting on the person, where a long pull has got to, and how the run ended. Names and
//! fields are the ones the main window's page sent until the app took the run over (2026-12-22). Numbers and ids only: a
//! name, a path or a line of output is never in them but for a failure's scrubbed words (failure_facts.rs). Pure.

use std::collections::BTreeMap;
use std::time::{Duration, Instant};

use intentic_ic_client::RequirementState;
use serde_json::{json, Map, Value};

use crate::setup_bar::Bar;

/// An event's properties.
pub type Facts = Map<String, Value>;

/// `json!({ … })` as an event's properties.
pub fn facts(value: Value) -> Facts {
    match value {
        Value::Object(facts) => facts,
        _ => Facts::new(),
    }
}

/// The facts as a page's script sent them: a whole number without decimals, so a field reads one way in every event.
pub fn as_sent(mut told: Facts) -> Facts {
    for value in told.values_mut() {
        if let Some(whole) = value
            .as_f64()
            .filter(|number| value.is_f64() && number.fract() == 0.0)
        {
            *value = json!(whole as i64);
        }
    }
    told
}

/// ic's two designed stops (its prepare/mod.rs): it needs the person's consent, or Windows to end the session.
pub const NEEDS_CONSENT: i32 = 3;
pub const NEEDS_RESTART: i32 = 4;

/// Seconds to a tenth, as every timing here is reported in.
pub fn seconds(elapsed: Duration) -> f64 {
    (elapsed.as_millis() as f64 / 100.0).round() / 10.0
}

/// How a run ended, and with it the step it ended on: the reader's stop first, then the two designed stops, which are
/// their own words and not failures, then the exit.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ending {
    Done,
    Failed,
    Stopped,
    Parked,
    Consent,
}

impl Ending {
    pub fn of(ok: bool, code: Option<i32>, stopped: bool) -> Ending {
        match code {
            _ if stopped => Ending::Stopped,
            Some(NEEDS_RESTART) => Ending::Parked,
            Some(NEEDS_CONSENT) => Ending::Consent,
            _ if ok => Ending::Done,
            _ => Ending::Failed,
        }
    }

    pub fn word(self) -> &'static str {
        match self {
            Ending::Done => "done",
            Ending::Failed => "failed",
            Ending::Stopped => "stopped",
            Ending::Parked => "parked",
            Ending::Consent => "consent",
        }
    }
}

/// What a finished run counted of itself.
#[derive(Debug, Clone, Default)]
pub struct Counted {
    pub took: Duration,
    pub code: Option<i32>,
    /// Steps heard, and the last of them.
    pub steps: u32,
    pub last_step: Option<String>,
}

/// How a finished run reads in `desktop_install_finished` (2026-11-21): `outcome` is `done`, `failed`, `needsYou` (a
/// designed stop; `needs` says which) or `stopped` (the reader's own Stop); `ok` is there only for the first two, since a
/// stop that waits on its person is neither. The step it stood on is `failedStep` for a failure only, `endedStep` for the
/// other two.
pub fn finished(run: &Counted, ending: Ending) -> Facts {
    let mut told = facts(json!({
        "durationMs": run.took.as_millis() as u64,
        "exitCode": run.code,
        "steps": run.steps,
    }));
    let (outcome, more, stood) = match ending {
        Ending::Consent => ("needsYou", Some(("needs", json!("consent"))), "endedStep"),
        Ending::Parked => ("needsYou", Some(("needs", json!("restart"))), "endedStep"),
        Ending::Stopped => ("stopped", None, "endedStep"),
        Ending::Done => ("done", Some(("ok", json!(true))), ""),
        Ending::Failed => ("failed", Some(("ok", json!(false))), "failedStep"),
    };
    told.insert("outcome".into(), json!(outcome));
    if let Some((key, value)) = more {
        told.insert(key.into(), value);
    }
    if let Some(step) = run.last_step.as_ref().filter(|_| !stood.is_empty()) {
        told.insert(stood.into(), json!(step));
    }
    told
}

/// How often a running pull reports where it has got to (`desktop_install_progress`).
const PULL_REPORT_EVERY: Duration = Duration::from_secs(30);

/// Whether the pull, running at `now`, is due its next report: every [`PULL_REPORT_EVERY`] from the step's start, counted
/// from the last one `sent`. False for any other step, and once the run has ended.
pub fn pull_report_due(bar: &Bar, sent: Option<Instant>, now: Instant) -> bool {
    let since = sent.map_or(bar.step_started, |sent| sent.max(bar.step_started));
    bar.pulling() && now.saturating_duration_since(since) >= PULL_REPORT_EVERY
}

/// A run's position, as `desktop_install_progress` and `desktop_install_abandoned` carry it: its step, the bar, how long
/// it and its step have run, docker's layers heard, the pull's bytes in megabytes and their rate over the last minute,
/// and the time left; null where it is not known.
pub fn position(bar: &Bar, now: Instant) -> Facts {
    let shown = bar.shown(now);
    let megabytes = |bytes: f64| (bytes / (1024.0 * 1024.0) * 10.0).round() / 10.0;
    let pull = shown.download.as_ref();
    facts(json!({
        "step": bar.phase(),
        "percent": shown.percent,
        "elapsedSeconds": seconds(now.saturating_duration_since(bar.started)),
        "stepSeconds": seconds(now.saturating_duration_since(bar.step_started)),
        "layers": bar.layers(),
        "downloadedMb": pull.map(|pull| megabytes(pull.done)),
        "downloadTotalMb": pull.map(|pull| megabytes(pull.total)),
        "bytesPerSecond": pull.and_then(|pull| pull.per_second).map(f64::round),
        "remainingSeconds": shown.remaining_seconds,
    }))
}

/// One requirement row's clock, from its first `running` report.
#[derive(Debug, Clone, PartialEq)]
struct RowClock {
    started: Instant,
    /// Since when its reports have said the person is needed (`needs: "you"`), while they still say so.
    you_since: Option<Instant>,
    /// Already spent waiting on the person before that.
    waited: Duration,
}

impl RowClock {
    fn waited(&self, now: Instant) -> Duration {
        let going = self
            .you_since
            .map(|since| now.saturating_duration_since(since));
        self.waited + going.unwrap_or_default()
    }

    /// A row that finished, or that the run ended under, as `desktop_install_requirement` carries it.
    fn time(&self, id: &str, outcome: &str, now: Instant) -> Facts {
        facts(json!({
            "id": id,
            "outcome": outcome,
            "seconds": seconds(now.saturating_duration_since(self.started)),
            "waitedForYouSeconds": seconds(self.waited(now)),
        }))
    }
}

/// The attempt's requirement rows that are running, by id.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct RowClocks(BTreeMap<String, RowClock>);

impl RowClocks {
    /// One report of a row: a `running` one starts its clock (and its wait on the person whenever it says so, stopping it
    /// when it no longer does), one that finishes hands back its time. A row that finishes without ever having run has no
    /// time to report.
    pub fn heard(&mut self, row: &RequirementState, now: Instant) -> Option<Facts> {
        if row.state != "running" {
            let clock = self.0.remove(&row.id)?;
            return Some(clock.time(&row.id, &row.state, now));
        }
        let clock = self.0.entry(row.id.clone()).or_insert(RowClock {
            started: now,
            you_since: None,
            waited: Duration::ZERO,
        });
        if row.needs.as_deref() == Some("you") {
            clock.you_since.get_or_insert(now);
        } else {
            clock.waited = clock.waited(now);
            clock.you_since = None;
        }
        None
    }

    /// Every row still running when the run ended, ended the way the run did: one that stopped to ask for consent stopped
    /// its rows with it.
    pub fn out(&mut self, ending: Ending, now: Instant) -> Vec<Facts> {
        let outcome = match ending {
            Ending::Consent => "stopped",
            other => other.word(),
        };
        std::mem::take(&mut self.0)
            .iter()
            .map(|(id, clock)| clock.time(id, outcome, now))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::setup_bar::tests::{after, hear, pulling, reading};
    use crate::setup_bar::Bar;

    /* A STEP'S TIME: which step a line moves the run off is folder_setup.rs `StepClock`'s, held by its own tests. */

    #[test]
    fn a_run_ends_as_the_readers_stop_then_the_two_designed_stops_then_the_exit() {
        let of = Ending::of;
        assert_eq!(of(true, Some(0), false), Ending::Done);
        assert_eq!(of(false, Some(1), false), Ending::Failed);
        assert_eq!(of(false, Some(4), false), Ending::Parked);
        assert_eq!(of(false, Some(3), false), Ending::Consent);
        // A stop kills the tree, which exits with no code or any code: still the reader's stop.
        assert_eq!(of(false, None, true), Ending::Stopped);
        assert_eq!(of(false, Some(1), true), Ending::Stopped);
        assert_eq!(of(false, None, false), Ending::Failed);
    }

    #[test]
    fn time_is_counted_in_seconds_to_a_tenth() {
        assert_eq!(seconds(Duration::from_millis(1_249)), 1.2);
        assert_eq!(seconds(Duration::from_millis(1_250)), 1.3);
    }

    #[test]
    fn a_whole_number_is_sent_without_decimals() {
        let told = as_sent(facts(
            json!({ "percent": 40.0, "seconds": 1.2, "steps": 3 }),
        ));
        let sent = serde_json::to_string(&told).unwrap();
        assert_eq!(sent, r#"{"percent":40,"seconds":1.2,"steps":3}"#);
    }

    /* A REQUIREMENT ROW'S TIME. */

    fn row(id: &str, state: &str, needs_you: bool) -> RequirementState {
        RequirementState {
            id: id.into(),
            state: state.into(),
            needs: needs_you.then(|| "you".into()),
            ..RequirementState::default()
        }
    }

    #[test]
    fn a_row_runs_from_its_first_report_to_its_finish_and_counts_the_wait_on_the_person_apart() {
        let start = Instant::now();
        let mut clocks = RowClocks::default();
        // Windows asks for permission: the row waits on the person until a report no longer says so.
        for (needs_you, at) in [
            (false, 0),
            (false, 30_000),
            (true, 60_000),
            (true, 70_000),
            (false, 95_000),
        ] {
            let running = row("docker-desktop", "running", needs_you);
            assert_eq!(clocks.heard(&running, after(start, at)), None);
        }
        let done = clocks.heard(&row("docker-desktop", "done", false), after(start, 120_000));
        assert_eq!(
            done.map(Value::Object),
            Some(
                json!({ "id": "docker-desktop", "outcome": "done", "seconds": 120.0, "waitedForYouSeconds": 35.0 })
            )
        );
        assert_eq!(clocks, RowClocks::default());
    }

    #[test]
    fn a_row_that_finishes_while_still_waiting_counts_the_wait_up_to_its_finish() {
        let start = Instant::now();
        let mut clocks = RowClocks::default();
        clocks.heard(&row("wsl-features", "running", true), after(start, 1_000));
        clocks.heard(&row("wsl-features", "running", true), after(start, 5_000));
        let failed = clocks.heard(&row("wsl-features", "failed", false), after(start, 9_000));
        assert_eq!(
            failed.map(Value::Object),
            Some(
                json!({ "id": "wsl-features", "outcome": "failed", "seconds": 8.0, "waitedForYouSeconds": 8.0 })
            )
        );
        // A row that never ran has no time to report.
        assert_eq!(
            clocks.heard(&row("docker-users", "done", false), start),
            None
        );
    }

    #[test]
    fn the_rows_still_running_at_the_end_end_as_the_run_did() {
        let start = Instant::now();
        let mut clocks = RowClocks::default();
        clocks.heard(&row("docker-running", "running", false), start);
        clocks.heard(&row("docker-users", "running", true), after(start, 2_000));
        let mut asked = clocks.clone();
        let out: Vec<Value> = clocks
            .out(Ending::Parked, after(start, 10_000))
            .into_iter()
            .map(Value::Object)
            .collect();
        assert_eq!(
            out,
            [
                json!({ "id": "docker-running", "outcome": "parked", "seconds": 10.0, "waitedForYouSeconds": 0.0 }),
                json!({ "id": "docker-users", "outcome": "parked", "seconds": 8.0, "waitedForYouSeconds": 8.0 }),
            ]
        );
        let stopped = asked.out(Ending::Consent, after(start, 10_000));
        assert!(stopped.iter().all(|row| row["outcome"] == "stopped"));
        assert!(clocks.out(Ending::Failed, start).is_empty());
    }

    /* A LONG PULL, AND A RUN LEFT BEHIND: where it had got to, in numbers only. */

    #[test]
    fn a_pull_reports_every_thirty_seconds_from_its_start_and_only_while_it_runs() {
        let start = Instant::now();
        let at = |ms: u64| after(start, ms);
        let bar = pulling(start, 10_000);
        assert!(!pull_report_due(&bar, None, at(39_999)));
        assert!(pull_report_due(&bar, None, at(40_000)));
        assert!(!pull_report_due(&bar, Some(at(40_000)), at(69_999)));
        assert!(pull_report_due(&bar, Some(at(40_000)), at(70_000)));
        // A report sent in an earlier attempt's pull says nothing about this one's clock.
        assert!(!pull_report_due(&bar, Some(at(5_000)), at(30_000)));
        let mut ended = bar.clone();
        ended.end(false);
        let mut starting = bar;
        hear(
            &mut starting,
            "intentic: [starting-sandbox] going",
            at(50_000),
        );
        assert!(!pull_report_due(&starting, None, at(200_000)));
        assert!(!pull_report_due(&ended, None, at(200_000)));
    }

    #[test]
    fn a_pull_is_told_in_numbers() {
        let start = Instant::now();
        let mut bar = pulling(start, 10_000);
        for at in 0..4 {
            hear(
                &mut bar,
                &reading(200 + at * 50),
                after(start, 20_000 + at * 10_000),
            );
        }
        bar.tick(after(start, 50_000));
        let told = position(&bar, after(start, 50_000));
        for (key, value) in [
            ("step", json!("pulling-image")),
            ("elapsedSeconds", json!(50.0)),
            ("stepSeconds", json!(40.0)),
            ("layers", json!(0)),
            ("downloadedMb", json!(350.0)),
            ("downloadTotalMb", json!(2200.0)),
            ("bytesPerSecond", json!(5.0 * 1024.0 * 1024.0)),
        ] {
            assert_eq!(told[key], value, "{key}");
        }
        // Nothing but the step's id is anything but a number.
        assert!(told
            .iter()
            .all(|(key, value)| key == "step" || value.is_number()));
    }

    #[test]
    fn what_a_run_does_not_know_is_said_as_nothing() {
        let start = Instant::now();
        let told = position(&pulling(start, 10_000), after(start, 20_000));
        for key in ["downloadedMb", "downloadTotalMb", "bytesPerSecond"] {
            assert!(told[key].is_null(), "{key}");
        }
        let fresh = Bar::start(Vec::new(), 0.0, start);
        assert!(position(&fresh, start)["step"].is_null());
    }

    /* A STOP THAT WAITS ON ITS PERSON (2026-11-21). */

    #[test]
    fn a_designed_stop_and_the_readers_stop_are_neither_ok_nor_not() {
        let run = Counted {
            took: Duration::from_millis(5),
            code: Some(3),
            steps: 2,
            last_step: Some("checking-docker".into()),
        };
        assert_eq!(
            Value::Object(finished(&run, Ending::Consent)),
            json!({ "durationMs": 5, "exitCode": 3, "steps": 2, "outcome": "needsYou", "needs": "consent", "endedStep": "checking-docker" })
        );
        assert_eq!(finished(&run, Ending::Parked)["needs"], "restart");
        assert_eq!(
            Value::Object(finished(&run, Ending::Stopped)),
            json!({ "durationMs": 5, "exitCode": 3, "steps": 2, "outcome": "stopped", "endedStep": "checking-docker" })
        );
        assert_eq!(
            Value::Object(finished(&run, Ending::Failed)),
            json!({ "durationMs": 5, "exitCode": 3, "steps": 2, "outcome": "failed", "ok": false, "failedStep": "checking-docker" })
        );
        assert_eq!(
            Value::Object(finished(&run, Ending::Done)),
            json!({ "durationMs": 5, "exitCode": 3, "steps": 2, "outcome": "done", "ok": true })
        );
    }
}
