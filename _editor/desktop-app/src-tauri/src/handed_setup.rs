//! A SANDBOX'S SETUP HANDED OVER TO THIS COMPUTER, by a page (`intentic://setup`, windows/links.rs) or made here
//! (new_sandbox.rs): run by the app itself, out of sight, whichever window is open and with none.
//!
//! It runs on arrival, since asking for it is the consent; what it would change on this computer is still asked, on its
//! requirements card. One setup at a time goes on this computer's docker, a folder's own included: the folders' supervisor
//! (folder_setup.rs) gives each its turn, and this file says what one handed over does with it ([`rules`]), follows its
//! run, and keeps it across the restart Windows asks for ([`park`]). The page draws what it is told ([`told`]).
//! _(2026-12-22) Until then the main window's page held the run, and its own file for the restart._

use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use intentic_ic_client::{setup_plan, Event, Line, RequirementState, SetupInput};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::failure_facts::{failure_facts, home_of, Hide, Said};
use crate::folder_setup::{Record, Standing, StepClock};
use crate::install_funnel::{
    facts, finished, position, pull_report_due, seconds, Counted, Ending, Facts, RowClocks,
    NEEDS_CONSENT, NEEDS_RESTART,
};
use crate::processes::ProcessReport;
use crate::scripts::{Ended, Heard, RunEvent, Stream};
use crate::setup_bar::Bar;
use crate::setup_link::SetupArgs;
use crate::setup_progress::{command_failure, WaitingFor};
use crate::state::SessionEnd;
use crate::windows::setup::SetupReport;

pub mod app;
mod park;
mod rules;
#[cfg(test)]
mod tests;
mod told;

use park::ParkFile;
use rules::{decide, pc_gate, Decision, Due, FreshCode, Gate, Pc, RenewFrom, Trigger};
use told::{process_of, report_of, state_of, view_of, View, Words};

/// Every handed-over setup's id begins so, its process's with it: the sandbox it makes, or `here` for one that names none.
pub const PREFIX: &str = "sandbox-setup:";

/// An unanswered ask for a code is asked again this many times in all, this far apart: the first seconds after a sign-in
/// often have no network yet.
const RENEW_TRIES: u32 = 3;
const RENEW_PAUSE: Duration = Duration::from_secs(5);
/// How long a command that said it failed may keep its setup alive before the setup is stopped for it.
const COMMAND_FAILURE_GRACE: Duration = Duration::from_secs(2);
/// How long a setup waits for this PC's check before it parks rather than keep the page waiting on nothing: the check runs
/// at launch, and usually answers in seconds.
const CHECK_QUICK: Duration = Duration::from_secs(2);
/// The highest a re-run's bar starts from: an attempt that got far and then stopped still has its last steps to do.
const HIGHEST_FLOOR: f64 = 90.0;
/// Every report is sent again this often while the setup runs or waits, so a page's silence means the app is gone (a still
/// bar once read as that, and a second install started, 2026-10-12).
const HEARTBEAT: Duration = Duration::from_secs(4);
/// How a requirement's row stands, as ic says it; anything else is not a row's state.
const ROW_STATES: [&str; 3] = ["running", "done", "failed"];
/// How often a running setup's bar moves between lines.
const TICK: Duration = Duration::from_secs(1);

/// One setup handed over: its record, as a folder's is kept, and what only it has.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Handed {
    pub record: Record,
    /// What it was asked with. SECRET: the code grants the sandbox, and `cf_token` a Cloudflare account. It is written only
    /// to the park's file, and nothing told, sent or logged of a setup reads more of it than the names.
    request: SetupArgs,
    /// Which way the session was to end for it, and when it was parked, Unix seconds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    how: Option<SessionEnd>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    parked_at: Option<u64>,
    #[serde(skip)]
    live: Live,
}

/// What holds only while the app runs: the attempt it is on, and what has been told of it.
#[derive(Default)]
struct Live {
    /// What asked for its next run, until that starts.
    asked: Option<Trigger>,
    renew: Option<RenewFrom>,
    renewing: bool,
    renewed: Option<bool>,
    /// How long it had been parked, and its code's age, when a fresh one was asked for: what the funnel hears, since the
    /// fresh code's own age says nothing.
    aged: Option<(u64, u64)>,
    /// The code minted here after a refused claim: refused in turn, it is a failure to show, never a reason to mint again.
    minted: Option<String>,
    /// The way the session ended that it came back from, and whether it has been picked up since.
    back: Option<SessionEnd>,
    resuming: bool,
    /// Whether Docker answered when it was last asked about.
    docker: Option<bool>,
    /// What each of the attempt's events says about the run it belongs to, fixed at its start.
    attempt: Facts,
    bar: Option<Bar>,
    clock: StepClock,
    clocks: RowClocks,
    rows: Vec<RequirementState>,
    /// The last attempt's requirements stay up while this one examines the computer again.
    carried: bool,
    stopping: Option<Stop>,
    /// The run has been told to end.
    killed: bool,
    /// A machine of ours takes the sandbox once this has stopped.
    hosted: bool,
    exit: Option<i32>,
    error: Option<String>,
    command_failure: Option<(String, Instant)>,
    refused: bool,
    expired: bool,
    steps: u32,
    last_step: Option<String>,
    pull_sent: Option<Instant>,
    /// Everything the run said but its markers, for a page opened since.
    lines: Vec<RunEvent>,
    /// The question last reported as shown.
    shown: String,
    /// Put away by its reader, and kept only for the restart or the sign-out it waits for.
    away: bool,
    /// What was last told of it: to the workspace's page, and when, and as a process.
    report: Option<(SetupReport, Instant)>,
    process: Option<ProcessReport>,
}

/// Who asked for a stop: the card's own Stop, or the page taking the sandbox to a machine of ours.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Stop {
    Card,
    Hosted,
}

impl Stop {
    fn word(self) -> &'static str {
        match self {
            Stop::Card => "card",
            Stop::Hosted => "hosted",
        }
    }
}

/// How a setup leaves the list.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Leave {
    /// Its sandbox runs: its process stays a moment, with its Open.
    Done,
    /// Given up, put away, or replaced.
    Closed,
    /// A machine of ours tells its process from here on (new_sandbox.rs).
    Hosted,
}

/// What a run of the script came to: why it did not work out, when it did not, and how it ended if it started at all.
pub struct Ran {
    failure: Option<String>,
    ended: Option<Ended>,
}

/// One thing for the pages: sent in the order it was told, off the lock.
pub enum Told {
    View(Option<View>),
    Report(SetupReport),
    Process(ProcessReport),
    ProcessGone(String),
}

/// What a setup asks of the app and of this computer; a stand-in in the tests.
pub trait World: Send + Sync {
    /// This PC as it is known now, waiting at most `wait` for a check on its way.
    fn pc(&self, wait: Duration) -> Pc;
    /// Whether Docker answers. BLOCKING, for seconds.
    fn docker(&self) -> bool;
    fn recheck_pc(&self);
    fn set_up_pc(&self);
    /// A code for the same sandbox. BLOCKING.
    fn fresh_code(&self, args: &SetupArgs) -> FreshCode;
    fn pause(&self, rest: Duration);
    /// The script, run to its end. BLOCKING, for minutes.
    fn run(&self, args: &SetupArgs, consented: bool, heard: Heard, log: Started) -> Ran;
    fn running(&self) -> bool;
    fn stop(&self) -> Result<(), String>;
    /// The app's own books on a sandbox that runs here now.
    fn made(&self, args: &SetupArgs);
    fn end_session(&self, how: SessionEnd) -> Result<(), String>;
    /// Nothing more is parked, or a run ended: the sign-in entry may go (resume.rs).
    fn at_rest(&self);
    fn hosted(&self, sandbox_id: String, name: String);
    /// One event for the funnel.
    fn note(&self, event: &str, facts: Facts);
    /// Never blocks: told under the lock.
    fn tell(&self, told: Told);
}

/// Told where the run's transcript is, as it starts.
pub type Started = Box<dyn FnOnce(Option<String>) + Send>;

/// Work a setup's turn came to, for a thread of its own: its run, or its ask for a fresh code.
pub struct Work {
    /// What it makes, when it takes this computer's docker.
    pub going: Option<String>,
    pub go: Box<dyn FnOnce() + Send>,
}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|since| since.as_secs())
        .unwrap_or(0)
}

fn id_of(args: &SetupArgs) -> String {
    let named = args
        .sandbox_id
        .as_deref()
        .filter(|id| !id.is_empty() && !id.chars().any(char::is_whitespace));
    format!("{PREFIX}{}", named.unwrap_or("here"))
}

impl Handed {
    fn new(request: SetupArgs) -> Handed {
        let now = unix_now() * 1000;
        Handed {
            record: Record {
                id: id_of(&request),
                name: request.name.clone().unwrap_or_default(),
                sandbox_id: request.sandbox_id.clone(),
                slug: request.slug.clone(),
                asked_at: now,
                updated_at: now,
                ..Record::default()
            },
            request,
            how: None,
            parked_at: None,
            live: Live {
                asked: Some(Trigger::Arrival),
                ..Live::default()
            },
        }
    }

    /// One an older release parked.
    fn of_parked(parked: park::Parked) -> Handed {
        let mut setup = Handed::new(parked.args);
        setup.record.asked_at = parked.saved_at * 1000;
        setup.how = Some(parked.how);
        setup.parked_at = Some(parked.saved_at);
        setup.record.resume_on_launch = true;
        setup.back()
    }

    /// Back from the restart it was parked across, already agreed to: the restart was this app's, on that answer. What
    /// it asked for before is answered, and its run says what is still missing.
    fn back(mut self) -> Handed {
        self.record.standing = Standing::default();
        self.record.consented = true;
        self.record.requirements.clear();
        self.record.log_path = None;
        self.live = Live {
            asked: Some(Trigger::Resume),
            back: self.how,
            ..Live::default()
        };
        self
    }

    fn running(&self) -> bool {
        matches!(self.record.standing, Standing::Creating { .. })
    }

    /// Running, or about to: a reader's press has nothing to add, and its Stop does.
    fn on_its_way(&self) -> bool {
        matches!(
            self.record.standing,
            Standing::Creating { .. } | Standing::Queued { .. }
        )
    }

    fn parked_for_pc(&self) -> bool {
        self.record.standing
            == Standing::Waiting {
                waiting_for: WaitingFor::PcSetup,
            }
    }

    /// Left by a restart, and still to be looked at.
    fn coming_back(&self) -> bool {
        self.live.asked == Some(Trigger::Resume)
            && self.record.standing == Standing::Queued { behind: None }
    }

    /// The exit was one of ic's two designed stops, and the list it stopped on arrived: the list is the message.
    fn stopped_by_design(&self) -> bool {
        matches!(self.live.exit, Some(NEEDS_CONSENT | NEEDS_RESTART))
            && !self.record.requirements.is_empty()
    }

    /// Whether the list still asks something: gone once every row reports `done`, or once the code has run out.
    fn requirements_shown(&self) -> bool {
        let done = |id: &str| {
            let row = self.live.rows.iter().find(|row| row.id == id);
            row.is_some_and(|row| row.state == "done")
        };
        let asked = &self.record.requirements;
        !self.live.expired && asked.iter().any(|asked| !done(&asked.id))
    }

    fn requirement_ids(&self) -> Vec<String> {
        let asked = self.record.requirements.iter();
        asked.map(|asked| asked.id.clone()).collect()
    }

    fn due(&self) -> Due {
        Due {
            busy: self.running() || self.live.renewing,
            asked: self.live.asked,
            renew: self.live.renew,
            parked: self.parked_for_pc(),
            parked_at: self.parked_at,
            minted_at: self.request.minted_at,
            renewed: self.live.renewed,
        }
    }

    /// The requirements as the funnel hears them: ids, what each asks of the reader, and how far each row got, never their
    /// words (a requirement's sentences name the Windows account).
    fn requirement_facts(&self) -> Facts {
        let asked = &self.record.requirements;
        if asked.is_empty() {
            return Facts::new();
        }
        let state = |id: &str| {
            let row = self.live.rows.iter().find(|row| row.id == id);
            json!(row.map_or("pending", |row| row.state.as_str()))
        };
        let actions: Facts = asked
            .iter()
            .map(|asked| (asked.id.clone(), json!(asked.action)))
            .collect();
        let states: Facts = asked
            .iter()
            .map(|asked| (asked.id.clone(), state(&asked.id)))
            .collect();
        facts(json!({
            "requirements": self.requirement_ids(),
            "requirementActions": actions,
            "requirementStates": states,
        }))
    }

    fn percent(&self) -> f64 {
        self.live.bar.as_ref().map_or(0.0, Bar::percent)
    }

    /// Where the reader left it: the bar's position and its step; nothing about the machine.
    fn where_left(&self, now: Instant) -> Facts {
        let Some(bar) = &self.live.bar else {
            return Facts::new();
        };
        let mut left = facts(json!({
            "percent": bar.percent(),
            "elapsedMs": now.saturating_duration_since(bar.started).as_millis() as u64,
        }));
        if let Some(step) = bar.phase() {
            left.insert("step".into(), json!(step));
        }
        left
    }

    /// Whether something is still to come of it once its card is put away: the restart or the sign-out it waits for, which
    /// This device's page goes on offering, or the launch after one already asked for.
    fn outlives_its_card(&self) -> bool {
        self.record.resume_on_launch
            || matches!(
                self.record.standing,
                Standing::Waiting {
                    waiting_for: WaitingFor::Restart | WaitingFor::SignOut
                }
            )
    }

    /// Kept for the next launch, before Windows is asked for anything.
    fn park(&mut self, how: SessionEnd) {
        self.record.resume_on_launch = true;
        self.how = Some(how);
        self.parked_at = Some(unix_now());
    }

    /// How a run that ended leaves it.
    fn stand(&self) -> Standing {
        if self.stopped_by_design() || self.requirements_shown() {
            Standing::Waiting {
                waiting_for: rules::asks(&self.record.requirements, self.live.back),
            }
        } else if self.live.stopping.is_some() {
            Standing::Stopped
        } else {
            Standing::Failed {
                reason: self.live.error.clone().unwrap_or_default(),
            }
        }
    }
}

/// `more` beside `told`.
fn with(mut told: Facts, more: &Facts) -> Facts {
    told.extend(more.clone());
    told
}

struct Held {
    setups: Vec<Handed>,
    file: ParkFile,
    /// The reader answered a requirements list with a go-ahead: about this run of the app, not one link.
    agreed: bool,
    /// The app is quitting: a run that ends now was cut short, and has been told of.
    leaving: bool,
    words: Words,
    view: Option<View>,
    beaten: Option<Instant>,
}

impl Held {
    fn find(&mut self, id: &str) -> Option<&mut Handed> {
        self.setups.iter_mut().find(|setup| setup.record.id == id)
    }

    fn save(&mut self) {
        self.file.save(&self.setups);
    }

    /// The one This device's page draws: the one running, else the last to come; one put away only when it is all there is.
    fn shown(&self) -> Option<&Handed> {
        let mut here = self.setups.iter().filter(|setup| !setup.live.away);
        let running = here.clone().find(|setup| setup.running());
        running.or(here.next_back()).or(self.setups.last())
    }
}

struct Desk {
    world: Box<dyn World>,
    held: Mutex<Held>,
}

/// The setups handed over (lib.rs `manage`).
#[derive(Clone)]
pub struct HandedSetups(Arc<Desk>);

impl HandedSetups {
    /// With what was parked when the app last ran, kept in `dir`.
    pub fn load(dir: &Path, world: Box<dyn World>) -> HandedSetups {
        let (file, setups) = ParkFile::load(dir);
        HandedSetups(Arc::new(Desk {
            world,
            held: Mutex::new(Held {
                setups,
                file,
                agreed: false,
                leaving: false,
                words: Words::default(),
                view: None,
                beaten: None,
            }),
        }))
    }

    fn world(&self) -> &dyn World {
        self.0.world.as_ref()
    }

    fn lock(&self) -> MutexGuard<'_, Held> {
        self.0.held.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /* WHAT IS TOLD, in the order it happened: under the lock, for the pages' own thread to send ([`app`]). */

    /// The setup `id` as it stands now, to whoever draws it, where that is news.
    fn tell(&self, held: &mut Held, id: &str, now: Instant) {
        let pc = self.world().pc(Duration::ZERO);
        let words = held.words.clone();
        if let Some(setup) = held.find(id) {
            self.tell_question(setup);
            let report = report_of(setup, &pc, &words, now);
            let last = setup.live.report.take();
            match report {
                Some(report) => {
                    let process = process_of(setup, &report);
                    if setup.live.process.as_ref() != Some(&process) {
                        self.world().tell(Told::Process(process.clone()));
                        setup.live.process = Some(process);
                    }
                    let told = last.filter(|(last, sent)| {
                        *last == report && now.saturating_duration_since(*sent) < HEARTBEAT
                    });
                    setup.live.report = told.or_else(|| {
                        self.world().tell(Told::Report(report.clone()));
                        Some((report, now))
                    });
                }
                // Nothing is told of it any more, where something was.
                None if last.is_some() => {
                    setup.live.process = None;
                    self.world().tell(Told::Report(closed(setup)));
                    self.world().tell(Told::ProcessGone(id.to_string()));
                }
                None => {}
            }
        }
        self.tell_view(held, &pc, now);
    }

    fn tell_view(&self, held: &mut Held, pc: &Pc, now: Instant) {
        let view = held.shown().map(|setup| view_of(setup, pc, now));
        if view != held.view {
            held.view.clone_from(&view);
            self.world().tell(Told::View(view));
        }
    }

    /// The card's question as the funnel sees it, once per distinct list: which rows, what each asks, how far each got.
    fn tell_question(&self, setup: &mut Handed) {
        let rows: Vec<String> = if setup.requirements_shown() {
            let asked = setup.record.requirements.iter();
            asked
                .map(|asked| format!("{}:{}", asked.id, asked.action))
                .collect()
        } else {
            Vec::new()
        };
        let shown = rows.join(",");
        if shown == setup.live.shown {
            return;
        }
        setup.live.shown = shown;
        if !setup.live.shown.is_empty() {
            let asked = facts(json!({
                "waitingFor": rules::asks(&setup.record.requirements, setup.live.back),
                "resumedFrom": setup.live.back,
            }));
            let told = with(asked, &setup.requirement_facts());
            self.world().note("desktop_requirements_shown", told);
        }
    }

    /// The setup `id` off the list, with its last word to the workspace's page and to its process.
    fn leave(&self, held: &mut Held, id: &str, how: Leave) {
        let Some(at) = held.setups.iter().position(|setup| setup.record.id == id) else {
            return;
        };
        let setup = held.setups.remove(at);
        if setup.record.resume_on_launch {
            held.save();
        }
        let mut last = closed(&setup);
        if how == Leave::Done {
            last.state = "done".into();
            last.percent = 100.0;
            self.world().tell(Told::Process(process_of(&setup, &last)));
        }
        // Both have heard the end of one put away already.
        if !setup.live.away {
            self.world().tell(Told::Report(last));
            if how == Leave::Closed {
                self.world().tell(Told::ProcessGone(id.to_string()));
            }
        }
        let pc = self.world().pc(Duration::ZERO);
        self.tell_view(held, &pc, Instant::now());
    }

    /// What is due by the clock: the bar moved on, a report sent again, a run told to end. Answers how long until the next.
    pub fn beat(&self, now: Instant) -> Duration {
        let mut rest = Duration::from_secs(60 * 60);
        let mut stuck = None;
        let mut stop = None;
        {
            let mut held = self.lock();
            let due = held
                .beaten
                .is_none_or(|last| now.saturating_duration_since(last) >= TICK);
            if due {
                held.beaten = Some(now);
            }
            let ids: Vec<String> = held
                .setups
                .iter()
                .map(|held| held.record.id.clone())
                .collect();
            for id in ids {
                let Some(setup) = held.find(&id) else {
                    continue;
                };
                if setup.running() {
                    rest = rest.min(TICK);
                    if setup.live.stopping.is_some() && !setup.live.killed {
                        stop = Some(id.clone());
                    }
                    let failed = setup.live.command_failure.as_ref();
                    if let Some((reason, said)) = failed.filter(|_| !setup.live.killed) {
                        let since = now.saturating_duration_since(*said);
                        if since >= COMMAND_FAILURE_GRACE {
                            stuck = Some((id.clone(), reason.clone()));
                        } else {
                            rest = rest.min(COMMAND_FAILURE_GRACE - since);
                        }
                    }
                }
                if !due {
                    continue;
                }
                if setup.running() {
                    if let Some(bar) = &mut setup.live.bar {
                        bar.tick(now);
                    }
                    self.report_pull(setup, now);
                }
                self.tell(&mut held, &id, now);
            }
            let sent = held.setups.iter().filter_map(|setup| {
                let live = matches!(state_of(setup), "running" | "waiting");
                setup.live.report.as_ref().filter(|_| live)
            });
            for (_, sent) in sent {
                rest = rest.min(HEARTBEAT.saturating_sub(now.saturating_duration_since(*sent)));
            }
        }
        if let Some(id) = stop {
            self.kill(&id);
        }
        if let Some((id, reason)) = stuck {
            self.kill_stuck(&id, reason);
        }
        rest.max(Duration::from_millis(50))
    }
}

/// The report that a setup has nothing more to say.
fn closed(setup: &Handed) -> SetupReport {
    SetupReport {
        name: setup.request.name.clone(),
        state: "closed".into(),
        ..SetupReport::default()
    }
}

/* WHAT HAPPENS TO ONE. */

impl HandedSetups {
    /// A setup handed over. It takes the place of any that is not on its way: a fresh link is a fresh conversation. One
    /// running for the same sandbox goes on, with this link's code for its next run; one running for another sandbox goes
    /// first.
    pub fn arrive(&self, args: SetupArgs) {
        let now = Instant::now();
        let mut held = self.lock();
        let id = id_of(&args);
        // One whose fresh code is still being asked for has no run: this link brings what it asks for.
        let runs = |same: &&mut Handed| same.running() && !same.live.renewing;
        if let Some(same) = held.find(&id).filter(runs) {
            same.request = args;
            return;
        }
        let mut fresh = Handed::new(args);
        let stays = |setup: &Handed| setup.running() || setup.live.asked == Some(Trigger::Arrival);
        let over: Vec<String> = held
            .setups
            .iter()
            .filter(|setup| setup.record.id != id && !stays(setup))
            .map(|setup| setup.record.id.clone())
            .collect();
        for gone in over {
            self.leave(&mut held, &gone, Leave::Closed);
        }
        if let Some(at) = held.setups.iter().position(|setup| setup.record.id == id) {
            let last = held.setups.remove(at);
            fresh.live.report = last.live.report;
            fresh.live.process = last.live.process;
            if last.record.resume_on_launch {
                held.save();
            }
        }
        held.setups.push(fresh);
        self.tell(&mut held, &id, now);
        drop(held);
        crate::folder_setup::kick();
    }

    /// Every setup, in the order they came.
    pub fn in_line(&self) -> Vec<String> {
        let held = self.lock();
        let setups = held.setups.iter();
        setups.map(|setup| setup.record.id.clone()).collect()
    }

    /// The setup that has this computer's docker now, by name.
    pub fn going(&self) -> Option<String> {
        let held = self.lock();
        let going = held.setups.iter().find(|setup| setup.running());
        going.map(|setup| setup.record.name.clone())
    }

    /// Whether one is kept for the next launch (resume.rs).
    pub fn parked(&self) -> bool {
        self.lock()
            .setups
            .iter()
            .any(|setup| setup.record.resume_on_launch)
    }

    /// How long the supervisor may rest before looking at these again: briefly while one waits its turn, and every half
    /// minute while one waits for this PC, where someone who installs Docker Desktop by hand meanwhile (2026-10-12) says
    /// nothing to this app.
    pub fn pause(&self) -> Duration {
        let held = self.lock();
        let rests = held.setups.iter().map(|setup| {
            if setup.live.asked.is_some() && !setup.due().busy {
                Duration::from_secs(5)
            } else if setup.parked_for_pc() {
                Duration::from_secs(30)
            } else {
                Duration::from_secs(120)
            }
        });
        rests.min().unwrap_or(Duration::from_secs(120))
    }

    /// The reader is back in a window, or this PC's own setup moved: a setup parked for it says so, or is looked at again.
    pub fn pc_moved(&self, look: bool) {
        let mut held = self.lock();
        let parked: Vec<String> = held
            .setups
            .iter()
            .filter(|setup| setup.parked_for_pc())
            .map(|setup| setup.record.id.clone())
            .collect();
        for id in &parked {
            self.tell(&mut held, id, Instant::now());
        }
        drop(held);
        if look && !parked.is_empty() {
            crate::folder_setup::kick();
        }
    }

    /// The setup's turn in the supervisor's round: what [`decide`] says of it, done, with work that takes its time handed
    /// back for a thread. `behind` names the setup that has this computer's docker (nameless while something else has it).
    /// BLOCKING while Docker is asked, for a setup that waits on the answer.
    pub fn turn(&self, id: &str, behind: Option<Option<&str>>) -> Option<Work> {
        let due = self.lock().find(id)?.due();
        let mut docker = None;
        let decision = decide(&due, unix_now(), || {
            let answers = self.world().docker();
            docker = Some(answers);
            let wait = if answers { Duration::ZERO } else { CHECK_QUICK };
            pc_gate(&self.world().pc(wait), answers)
        });
        let mut held = self.lock();
        let agreed = held.agreed;
        let setup = held.find(id)?;
        if setup.due() != due {
            // Something was pressed meanwhile: the next round decides on that.
            crate::folder_setup::kick();
            return None;
        }
        setup.live.docker = docker.or(setup.live.docker);
        match decision {
            Decision::Keep => None,
            Decision::GiveUp { too_old } => {
                let (aged, code) = setup.live.aged.unwrap_or_else(|| due.ages(unix_now()));
                setup.live.asked = None;
                setup.live.expired = true;
                setup.record.resume_on_launch = false;
                setup.record.consented = agreed;
                setup.record.standing = setup.stand();
                let mut told = facts(json!({ "agedSeconds": aged, "codeAgeSeconds": code }));
                if too_old {
                    told.insert("tooOld".into(), json!(true));
                }
                self.world().note("desktop_install_resume_expired", told);
                held.save();
                self.tell(&mut held, id, Instant::now());
                drop(held);
                self.world().at_rest();
                None
            }
            Decision::Renew(from) => {
                setup.live.renew = None;
                setup.live.renewing = true;
                setup.live.aged = Some(due.ages(unix_now()));
                let args = setup.request.clone();
                let (desk, id) = (self.clone(), id.to_string());
                Some(Work {
                    going: None,
                    go: Box::new(move || desk.renew(&id, from, &args)),
                })
            }
            Decision::Park(gate, trigger) => {
                self.wait_for_pc(&mut held, id, &due, gate, trigger);
                None
            }
            Decision::Run(trigger) => {
                if let Some(first) = behind {
                    // One setup at a time on this docker: it waits its turn, saying behind whom.
                    setup.live.asked = Some(trigger);
                    setup.record.standing = Standing::Queued {
                        behind: first.map(str::to_string),
                    };
                    self.tell(&mut held, id, Instant::now());
                    return None;
                }
                Some(self.begin(&mut held, id, &due, trigger))
            }
        }
    }

    /// Picked up after its restart: it runs, or waits for this PC, from here on.
    fn picked_up(&self, held: &mut Held, id: &str, due: &Due, trigger: Trigger) {
        if trigger != Trigger::Resume {
            return;
        }
        held.agreed = true;
        let aged = held.find(id).and_then(|setup| setup.live.aged);
        let (aged, code) = aged.unwrap_or_else(|| due.ages(unix_now()));
        let told = facts(json!({
            "agedSeconds": aged,
            "codeAgeSeconds": code,
            "renewed": due.renewed == Some(true),
        }));
        self.world().note("desktop_install_resumed", told);
        if let Some(setup) = held.find(id) {
            setup.live.resuming = true;
        }
    }

    /// Parked until this PC's own setup is done: kept as a restart keeps one, since that setup may well ask for a restart.
    /// A check made before Docker was installed by hand still says it is needed, so it is made again, once.
    fn wait_for_pc(&self, held: &mut Held, id: &str, due: &Due, gate: Gate, trigger: Trigger) {
        self.picked_up(held, id, due, trigger);
        let setting_up = self.world().pc(Duration::ZERO).setting_up();
        let Some(setup) = held.find(id) else { return };
        setup.park(SessionEnd::Restart);
        setup.live.asked = None;
        setup.record.standing = Standing::Waiting {
            waiting_for: WaitingFor::PcSetup,
        };
        if !due.parked {
            let told = json!({
                "action": "parked",
                "gate": gate,
                "trigger": trigger,
                "dockerReady": setup.live.docker,
            });
            self.world().note("desktop_install_pc_setup", facts(told));
            if gate == Gate::NeedsSetup && !setting_up {
                self.world().recheck_pc();
            }
        }
        held.save();
        // On a PC whose own setup comes first, the reader's go-ahead is for that.
        if trigger == Trigger::Consent && !setting_up {
            let told = json!({ "action": "pressed", "from": "consent" });
            self.world().note("desktop_install_pc_setup", facts(told));
            // The same press as This computer's "Set up this PC", told as that one is (onboarding/pc.ts `setUpThisPc`).
            let told = json!({ "action": "pressed", "from": "device" });
            self.world().note("onboarding_setup", facts(told));
            self.world().set_up_pc();
        }
        self.tell(held, id, Instant::now());
    }

    /// The setup's run, about to start. A re-run's bar starts where the last attempt left it, and the last attempt's list
    /// stays on screen until this one names its own, so what the reader just agreed to does not vanish meanwhile.
    fn begin(&self, held: &mut Held, id: &str, due: &Due, trigger: Trigger) -> Work {
        let now = Instant::now();
        self.picked_up(held, id, due, trigger);
        let agreed = held.agreed;
        let windows = self.world().pc(Duration::ZERO).windows;
        let setup = held.find(id).expect("held since it was found");
        let consented = setup.record.consented || agreed;
        let args = setup.request.clone();
        let syncing = args.sync_dir.as_deref().is_some_and(|dir| !dir.is_empty());
        let last = std::mem::take(&mut setup.live);
        let plan = setup_plan(SetupInput {
            windows,
            docker_ready: last.docker.unwrap_or(true),
            syncing,
            ..SetupInput::default()
        });
        let floor = last.bar.map_or(0.0, |bar| bar.percent().min(HIGHEST_FLOOR));
        setup.live = Live {
            minted: last.minted,
            back: last.back,
            resuming: last.resuming,
            docker: last.docker,
            attempt: facts(json!({ "resumed": last.resuming, "dockerReady": last.docker })),
            bar: Some(Bar::start(plan, floor, now)),
            carried: !setup.record.requirements.is_empty(),
            shown: last.shown,
            report: last.report,
            process: last.process,
            ..Live::default()
        };
        if due.parked {
            let told = json!({ "action": "continued" });
            self.world().note("desktop_install_pc_setup", facts(told));
        }
        let started = json!({
            "trigger": trigger,
            "sync": syncing,
            "consented": consented,
            "fromPercent": floor,
        });
        let started = with(facts(started), &setup.live.attempt);
        self.world().note("desktop_install_started", started);
        setup.record.standing = Standing::Creating {
            phase: None,
            step: None,
            percent: 0,
            left: None,
        };
        setup.record.attempt += 1;
        setup.record.started_at = Some(unix_now() * 1000);
        setup.record.consented = consented;
        setup.record.log_path = None;
        // A run that starts is no longer parked: left in the file, the next launch would run it a second time.
        let was_parked = std::mem::take(&mut setup.record.resume_on_launch);
        setup.parked_at = None;
        let name = setup.record.name.clone();
        if was_parked {
            held.save();
        }
        self.tell(held, id, now);
        let (desk, id) = (self.clone(), id.to_string());
        Work {
            going: Some(name),
            go: Box::new(move || desk.drive(&id, &args, consented)),
        }
    }

    fn drive(&self, id: &str, args: &SetupArgs, consented: bool) {
        let heard: Heard = {
            let (desk, id) = (self.clone(), id.to_string());
            Arc::new(move |stream, line: &Line| desk.hear(&id, stream, line, Instant::now()))
        };
        let started: Started = {
            let (desk, id) = (self.clone(), id.to_string());
            Box::new(move |log| {
                let mut held = desk.lock();
                if let Some(setup) = held.find(&id) {
                    setup.record.log_path = log;
                    desk.tell(&mut held, &id, Instant::now());
                }
            })
        };
        let ran = self.world().run(args, consented, heard, started);
        self.settle(id, args, ran, Instant::now());
        self.world().at_rest();
        crate::folder_setup::kick();
    }

    /// One line of the run.
    fn hear(&self, id: &str, stream: Stream, line: &Line, now: Instant) {
        let mut held = self.lock();
        let Some(setup) = held.find(id) else { return };
        let live = &mut setup.live;
        if let Some(reason) = command_failure(stream, &line.text) {
            live.command_failure = Some((reason.to_string(), now));
            live.error = Some(reason.to_string());
        }
        live.refused |= rules::claim_refused(&line.text);
        let phase = live.bar.as_mut().and_then(|bar| {
            bar.hear(stream, line, now);
            bar.phase()
        });
        let left = live.clock.heard(phase, None, now);
        let mut row = None;
        let mut marker = false;
        match &line.event {
            Some(Event::Step { phase, .. }) => {
                live.steps += 1;
                live.last_step = Some(phase.clone());
                // The setup went on after all, so the failure a command said was not its last word.
                if live.command_failure.take().is_some() {
                    live.error = None;
                }
            }
            Some(Event::Requirement(asked)) if !asked.id.is_empty() => {
                // A new run's first requirement replaces the last run's list.
                let asks = &mut setup.record.requirements;
                if std::mem::take(&mut live.carried) {
                    asks.clear();
                }
                asks.retain(|seen| seen.id != asked.id);
                asks.push(asked.clone());
                marker = true;
            }
            Some(Event::RequirementState(state))
                if !state.id.is_empty() && ROW_STATES.contains(&state.state.as_str()) =>
            {
                row = live.clocks.heard(state, now);
                live.rows.retain(|seen| seen.id != state.id);
                live.rows.push(state.clone());
                marker = true;
            }
            _ => {}
        }
        // The markers are this file's protocol, not output: the transcript on disk still has every byte.
        if !marker {
            live.lines.push(RunEvent::Line {
                run: crate::commands::SETUP_RUN.into(),
                stream,
                text: line.text.clone(),
                event: line.event.clone(),
            });
        }
        self.report_steps(setup, left, Ending::Done);
        self.report_rows(setup, row);
        self.report_pull(setup, now);
        self.tell(&mut held, id, now);
    }

    /* WHERE THE TIME GOES (install_funnel.rs): every step the run leaves, every requirement row that finishes, and at the
     * run's end the step and rows it ended under. */

    fn report_steps(&self, setup: &Handed, left: Vec<crate::folder_setup::Moved>, ending: Ending) {
        // A folder's setup times the agents' own steps inside these too; this one never did.
        for (_, step, took) in left.into_iter().filter(|(inside, ..)| inside.is_none()) {
            let told = facts(json!({
                "step": step,
                "seconds": seconds(took),
                "outcome": ending.word(),
            }));
            let told = with(told, &setup.live.attempt);
            self.world().note("desktop_install_step", told);
        }
    }

    fn report_rows(&self, setup: &Handed, rows: impl IntoIterator<Item = Facts>) {
        for mut row in rows {
            let resumed = setup.live.attempt.get("resumed").cloned();
            row.insert("resumed".into(), resumed.unwrap_or_default());
            self.world().note("desktop_install_requirement", row);
        }
    }

    /// A pull runs for minutes with no step to leave: where it has got to is what says whether a slow one was the network.
    fn report_pull(&self, setup: &mut Handed, now: Instant) {
        let live = &mut setup.live;
        let Some(bar) = live.bar.as_ref() else { return };
        if pull_report_due(bar, live.pull_sent, now) {
            live.pull_sent = Some(now);
            let told = with(position(bar, now), &live.attempt);
            self.world().note("desktop_install_progress", told);
        }
    }

    /// The run ended at `now`.
    fn settle(&self, id: &str, args: &SetupArgs, ran: Ran, now: Instant) {
        let mut held = self.lock();
        if held.leaving {
            return;
        }
        let Some(setup) = held.find(id) else { return };
        let ok = ran.failure.is_none();
        let code = ran.ended.as_ref().and_then(|ended| ended.code);
        let live = &mut setup.live;
        // It got through its examination, so a list still up from the last attempt describes a failure that is over.
        if std::mem::take(&mut live.carried) {
            setup.record.requirements.clear();
        }
        live.exit = code;
        if let Some(bar) = &mut live.bar {
            bar.tick(now);
            bar.end(ok);
        }
        let stopped = live.stopping;
        let ending = Ending::of(ok, code, stopped.is_some());
        let commands = live.command_failure.take().map(|(reason, _)| reason);
        // A designed stop carries no error, since the list is the message, and neither does a stop somebody asked for.
        // Where the list itself failed to arrive, the raw failure shows rather than nothing.
        let quiet = stopped.is_some() || setup.stopped_by_design();
        let live = &mut setup.live;
        live.error = ran
            .failure
            .filter(|_| !quiet)
            .map(|said| commands.unwrap_or(said));
        let (left, rows) = (live.clock.out(now), live.clocks.out(ending, now));
        self.report_steps(setup, left, ending);
        self.report_rows(setup, rows);
        self.report_finished(setup, args, ran.ended.as_ref(), ending, now);
        if ok {
            drop(held);
            self.world().made(args);
            self.leave(&mut self.lock(), id, Leave::Done);
            return;
        }
        let live = &mut setup.live;
        // The same link pressed again during the run brought a newer code already.
        if stopped.is_none() && live.refused && setup.request.code != args.code {
            live.asked = Some(Trigger::Arrival);
            setup.record.standing = Standing::default();
            return self.tell(&mut held, id, now);
        }
        // A code the platform no longer takes is swapped for a fresh one, once, and the run goes again on it.
        if stopped.is_none() && live.refused && live.minted.as_ref() != Some(&args.code) {
            live.renewing = true;
            drop(held);
            return self.renew(id, RenewFrom::Claim, args);
        }
        if !self.stopped_for_hosted(&mut held, id) {
            if let Some(setup) = held.find(id) {
                setup.record.standing = setup.stand();
            }
            self.tell(&mut held, id, now);
        }
    }

    /// Stopped because a machine of ours takes this sandbox over: its card goes with it, since "Try again" would set it up
    /// here as well. The page hears `stopped` first, so its button comes back if that machine falls through.
    fn stopped_for_hosted(&self, held: &mut Held, id: &str) -> bool {
        let Some(setup) = held
            .find(id)
            .filter(|setup| setup.live.stopping == Some(Stop::Hosted))
        else {
            return false;
        };
        setup.live.asked = None;
        setup.record.standing = Standing::Stopped;
        let last = SetupReport {
            state: "stopped".into(),
            percent: setup.percent(),
            ..closed(setup)
        };
        self.world().tell(Told::Report(last));
        let elsewhere = setup.live.hosted.then(|| {
            let named = setup.request.name.clone().unwrap_or_default();
            (setup.request.sandbox_id.clone().unwrap_or_default(), named)
        });
        let how = if elsewhere.is_some() {
            Leave::Hosted
        } else {
            Leave::Closed
        };
        self.leave(held, id, how);
        if let Some((sandbox, name)) = elsewhere {
            self.world().hosted(sandbox, name);
        }
        true
    }

    /// What the funnel hears of a finished run: how it ended, the requirements it stopped on, why it failed (the row that
    /// failed, else its last error line, its stop block whole, and security software's requirement, which names the
    /// product), and who stopped it.
    fn report_finished(
        &self,
        setup: &Handed,
        args: &SetupArgs,
        ended: Option<&Ended>,
        ending: Ending,
        now: Instant,
    ) {
        let live = &setup.live;
        let started = live.bar.as_ref().map_or(now, |bar| bar.started);
        let run = Counted {
            took: now.saturating_duration_since(started),
            code: live.exit,
            steps: live.steps,
            last_step: live.last_step.clone(),
        };
        let mut told = with(finished(&run, ending), &setup.requirement_facts());
        if ending == Ending::Failed {
            let block = ended.and_then(|ended| ended.said.why());
            let stop = ended.is_some_and(|ended| ended.said.stop().is_some());
            let line = block.as_deref().and_then(|why| why.lines().next());
            let mut asked = setup.record.requirements.iter();
            let said = Said {
                line: line.map(|line| format!("{}{line}", if stop { "error: " } else { "" })),
                row: live
                    .rows
                    .iter()
                    .rfind(|row| row.state == "failed" && row.detail.is_some())
                    .and_then(|row| row.detail.clone()),
                blocked: asked
                    .find(|asked| asked.id == crate::setup_progress::BLOCKED)
                    .map(|asked| asked.problem.clone()),
                block,
            };
            let hide = Hide {
                home: home_of(setup.record.log_path.as_deref()),
                code: Some(&args.code),
            };
            told.extend(failure_facts(&said, hide));
        }
        if let Some(stop) = live.stopping {
            told.insert("stopped".into(), json!(stop.word()));
        }
        self.world().note("desktop_install_finished", told);
    }

    /// The same setup on a code the platform hands out now: for one resumed on an old code, and for a run whose claim the
    /// platform refused as invalid or expired. BLOCKING, for up to three asks.
    fn renew(&self, id: &str, from: RenewFrom, args: &SetupArgs) {
        let mut tries = 1;
        let answer = loop {
            let answer = self.world().fresh_code(args);
            if answer != FreshCode::Unreached || tries == RENEW_TRIES {
                break answer;
            }
            tries += 1;
            self.world().pause(RENEW_PAUSE);
        };
        let word = answer.word();
        let answer = match answer {
            FreshCode::Code(fresh) => Some(*fresh),
            _ => None,
        };
        let fresh = answer.as_ref().is_some_and(|fresh| fresh.code != args.code);
        let told = json!({ "from": from, "answer": word, "fresh": fresh });
        self.world()
            .note("desktop_install_code_renewed", facts(told));
        let mut held = self.lock();
        // A link that arrived meanwhile is newer than what this was asked for, and has its place.
        let same = |setup: &&mut Handed| setup.request.code == args.code && setup.live.renewing;
        let Some(setup) = held.find(id).filter(same) else {
            return;
        };
        setup.live.renewing = false;
        let had = answer.is_some();
        if let Some(answer) = answer {
            setup.request = answer;
        }
        match from {
            RenewFrom::Resume => setup.live.renewed = Some(had),
            RenewFrom::Claim if self.stopped_for_hosted(&mut held, id) => return,
            RenewFrom::Claim => {
                let setup = held.find(id).expect("held since it was found");
                if fresh && setup.live.stopping.is_none() {
                    setup.live.minted = Some(setup.request.code.clone());
                    setup.live.asked = Some(Trigger::Renewed);
                    setup.record.standing = Standing::default();
                } else {
                    // None to be had here (signed out, offline, refused): the card's own way to one.
                    setup.live.expired = setup.live.stopping.is_none();
                    setup.record.standing = setup.stand();
                }
            }
        }
        self.tell(&mut held, id, Instant::now());
        drop(held);
        crate::folder_setup::kick();
    }
}

/* THE READER'S ANSWERS, given on either face's rail (processes.rs) or on This device's card, and a page's. */

impl HandedSetups {
    /// One answer to the setup `id`. BLOCKING where it ends a run, or the session.
    pub fn act(&self, id: &str, act: &str) {
        match act {
            "stop" => self.stop(id, Stop::Card, false),
            "consent" => self.press(id, Trigger::Consent),
            "recheck" => self.press(id, Trigger::Recheck),
            "retry" => self.press(id, Trigger::Retry),
            "restart-now" => self.end_session(id, SessionEnd::Restart),
            "sign-out" => self.end_session(id, SessionEnd::SignOut),
            "fresh-code" => self.fresh_code(id),
            "use-hosted" => self.elsewhere(id),
            "dismiss" => self.dismiss(id, false),
            // The page's alone: its way back, and its log.
            "put-away" => self.put_away(id),
            "log-shown" | "log-copied" | "log-folder" => self.log_used(id, &act["log-".len()..]),
            _ => {}
        }
    }

    /// A press that runs the setup again. While its run goes, or a fresh code is being asked for, it waits for that instead.
    fn press(&self, id: &str, trigger: Trigger) {
        let mut held = self.lock();
        let Some(setup) = held.find(id) else { return };
        if setup.on_its_way() || setup.live.renewing || setup.live.renew.is_some() {
            return;
        }
        setup.live.asked = Some(trigger);
        if !setup.parked_for_pc() {
            setup.record.standing = Standing::default();
        }
        held.agreed |= trigger == Trigger::Consent;
        self.tell(&mut held, id, Instant::now());
        drop(held);
        crate::folder_setup::kick();
    }

    /// The way on from a code that ran out: a fresh one minted here and the setup run again on it, where the reader is.
    fn fresh_code(&self, id: &str) {
        self.world()
            .note("desktop_install_fresh_code", Facts::new());
        let mut held = self.lock();
        let Some(setup) = held.find(id) else { return };
        let minted = setup.live.minted.as_ref() == Some(&setup.request.code);
        if !setup.on_its_way() && !setup.live.renewing && !minted {
            setup.live.renew = Some(RenewFrom::Claim);
            crate::folder_setup::kick();
        }
    }

    /// Its stop is set before the run is told to end, so the exit that makes reads as an answer, not a failure. One still
    /// in line has no run to end. `hosted`: a machine of ours takes the sandbox once it has stopped.
    fn stop(&self, id: &str, why: Stop, hosted: bool) {
        let mut held = self.lock();
        let Some(setup) = held.find(id) else { return };
        if !setup.on_its_way() || setup.live.stopping.is_some() {
            return;
        }
        let told = json!({ "percent": setup.percent(), "reason": why.word() });
        self.world().note("desktop_install_stopped", facts(told));
        setup.live.stopping = Some(why);
        setup.live.hosted = hosted;
        let running = setup.running();
        if !running && !self.stopped_for_hosted(&mut held, id) {
            if let Some(setup) = held.find(id) {
                setup.live.asked = None;
                setup.record.standing = setup.stand();
                setup.record.resume_on_launch = false;
            }
            held.save();
        }
        self.tell(&mut held, id, Instant::now());
        drop(held);
        if running {
            self.kill(id);
        }
    }

    /// The run told to end. One whose script has not started yet is told at the next beat.
    fn kill(&self, id: &str) {
        if !self.world().running() {
            return;
        }
        let ended = self.world().stop();
        let mut held = self.lock();
        let Some(setup) = held.find(id).filter(|setup| setup.running()) else {
            return;
        };
        match ended {
            Ok(()) => setup.live.killed = true,
            Err(error) => {
                setup.live.stopping = None;
                setup.live.error = Some(error);
            }
        }
        self.tell(&mut held, id, Instant::now());
    }

    /// A command that said it failed cannot leave its setup alive indefinitely: ended for it, and shown as failed by it.
    fn kill_stuck(&self, id: &str, reason: String) {
        let ended = self.world().stop();
        let mut held = self.lock();
        let not_stopped = held.words.not_stopped.clone();
        let Some(setup) = held.find(id).filter(|setup| setup.running()) else {
            return;
        };
        setup.live.killed = true;
        if let Err(error) = ended {
            setup.live.error = Some(format!(
                "{reason}\n{}",
                not_stopped.replace("{error}", &error)
            ));
        }
        self.tell(&mut held, id, Instant::now());
    }

    /// Restart and sign-out are one verb, both applied by Windows between sessions; the setup is saved first.
    fn end_session(&self, id: &str, how: SessionEnd) {
        let mut held = self.lock();
        let Some(setup) = held.find(id).filter(|setup| !setup.on_its_way()) else {
            return;
        };
        let told = json!({ "how": how, "requirements": setup.requirement_ids() });
        self.world().note("desktop_install_restart", facts(told));
        setup.park(how);
        held.save();
        drop(held);
        let Err(error) = self.world().end_session(how) else {
            return;
        };
        // Neither gets a second chance to explain itself, so a refusal is shown rather than silently doing nothing.
        let mut held = self.lock();
        if let Some(setup) = held.find(id) {
            setup.live.error = Some(error);
            self.tell(&mut held, id, Instant::now());
        }
    }

    /// The way out that is not "give up": this sandbox on a machine of ours, answered where the reader is.
    fn elsewhere(&self, id: &str) {
        let mut held = self.lock();
        let Some(setup) = held.find(id) else { return };
        let asked = state_of(setup) == "waiting";
        let told = json!({
            "from": if asked { "requirements" } else { "stopped" },
            "requirements": setup.requirement_ids(),
        });
        self.world().note("desktop_install_elsewhere", facts(told));
        let sandbox = setup.request.sandbox_id.clone().unwrap_or_default();
        if sandbox.is_empty() {
            return;
        }
        if setup.on_its_way() {
            drop(held);
            return self.stop(id, Stop::Hosted, true);
        }
        let name = setup.request.name.clone().unwrap_or_default();
        self.report_closed(setup);
        self.leave(&mut held, id, Leave::Hosted);
        drop(held);
        self.world().at_rest();
        self.world().hosted(sandbox, name);
    }

    fn report_closed(&self, setup: &Handed) {
        let told = facts(json!({ "state": state_of(setup) }));
        let told = with(told, &setup.where_left(Instant::now()));
        let told = with(told, &setup.requirement_facts());
        self.world().note("desktop_install_closed", told);
    }

    /// The card dismissed: on a question still open, the likeliest place to leave. One parked for this PC's own setup is
    /// given up here; `for_good` gives up one waiting for its restart too, which otherwise comes back after it.
    fn dismiss(&self, id: &str, for_good: bool) {
        let mut held = self.lock();
        let Some(setup) = held.find(id).filter(|setup| !setup.on_its_way()) else {
            return;
        };
        self.report_closed(setup);
        if for_good || setup.parked_for_pc() || !setup.outlives_its_card() {
            self.leave(&mut held, id, Leave::Closed);
        } else {
            setup.live.away = true;
            self.tell(&mut held, id, Instant::now());
        }
        drop(held);
        self.world().at_rest();
    }

    /// The transcript shown on the card, copied, or found on disk: someone stuck reading what the setup said.
    fn log_used(&self, id: &str, action: &str) {
        let mut held = self.lock();
        let Some(setup) = held.find(id) else { return };
        let mut told = facts(json!({ "action": action }));
        if action == "shown" {
            told.insert("running".into(), json!(setup.running()));
        }
        let told = with(told, &setup.where_left(Instant::now()));
        self.world().note("desktop_install_log", told);
    }

    /// Back to the workspace: the card goes, but for one still going, or still to carry on by itself.
    fn put_away(&self, id: &str) {
        let mut held = self.lock();
        if let Some(setup) = held.find(id) {
            let told = facts(json!({ "running": setup.running() }));
            let told = with(told, &setup.where_left(Instant::now()));
            self.world().note("desktop_install_dismissed", told);
        }
        let gone = |setup: &&mut Handed| !setup.on_its_way() && !setup.parked_for_pc();
        let Some(setup) = held.find(id).filter(gone) else {
            return;
        };
        if setup.outlives_its_card() {
            setup.live.away = true;
            self.tell(&mut held, id, Instant::now());
        } else {
            self.leave(&mut held, id, Leave::Closed);
        }
    }

    /// THE PAGE CALLING THE INSTALL OFF (2026-10-12, 2026-10-21): `intentic://setup-stop`, sent as a page takes the sandbox
    /// to a machine of ours, or by its Cancel. A run stops as the card's Stop stops it (`stopped`, never a failure); a
    /// setup whose card still asks something is given up as dismissing the card gives it up, a restart it waits for with
    /// it. Nothing for another sandbox.
    pub fn stop_for_page(&self, sandbox_id: &str) {
        let (id, going) = {
            let held = self.lock();
            let mut setups = held.setups.iter().filter(|setup| !setup.live.away);
            let Some(setup) =
                setups.find(|setup| setup.request.sandbox_id.as_deref() == Some(sandbox_id))
            else {
                return;
            };
            (setup.record.id.clone(), setup.on_its_way())
        };
        if going {
            self.stop(&id, Stop::Hosted, false);
        } else {
            self.dismiss(&id, true);
        }
    }

    /// The app is quitting, and stops the run with it (windows/quit.rs): where it was left goes to the funnel, and what
    /// the run says as it dies is nobody's news.
    pub fn quitting(&self) {
        let now = Instant::now();
        let mut held = self.lock();
        held.leaving = true;
        let run = held.setups.iter().find(|setup| setup.running());
        if let Some((setup, bar)) = run.and_then(|run| Some((run, run.live.bar.as_ref()?))) {
            let told = with(position(bar, now), &setup.live.attempt);
            self.world().note("desktop_install_abandoned", told);
        }
    }

    pub fn speak(&self, words: Words) {
        self.lock().words = words;
    }

    /// The card as it stands and everything its run has said, for a page that opened since.
    pub fn snapshot(&self) -> Snapshot {
        let pc = self.world().pc(Duration::ZERO);
        let held = self.lock();
        let shown = held.shown();
        Snapshot {
            view: shown.map(|setup| view_of(setup, &pc, Instant::now())),
            lines: shown
                .map(|setup| setup.live.lines.clone())
                .unwrap_or_default(),
        }
    }
}

/// What a page opened mid-run is given.
#[derive(Clone, Serialize)]
pub struct Snapshot {
    view: Option<View>,
    lines: Vec<RunEvent>,
}
