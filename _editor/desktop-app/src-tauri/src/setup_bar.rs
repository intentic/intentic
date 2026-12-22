//! A HANDED-OVER SETUP'S BAR, ON THE CLOCK: what its lines say (setup_progress.rs), and between them the time gone by, so a
//! long silent step still moves, the pull's bytes at the rate they come, and how long is left at this machine's own pace.
//! The model is sandbox-run's setup-progress.ts, number for number: the web reads the run of a connected machine with that
//! one, and the main window's page read this run with it until the app took the run over (handed_setup.rs, 2026-12-22).
//! Pure, given the clock.

use std::time::{Duration, Instant};

use intentic_ic_client::{Event, Line, SetupStep};
use serde::Serialize;

use crate::scripts::Stream;
use crate::setup_progress::Progress;

/// The bytes take the step to [`DOWNLOAD_CAP`]; Docker loading the image takes it the rest of the way towards
/// [`LOADED_CAP`], on the clock from the last byte, [`LOAD_SECONDS`] being roughly what a 2 GB load takes.
const DOWNLOAD_CAP: f64 = 0.9;
const LOADED_CAP: f64 = 0.98;
const LOAD_SECONDS: f64 = 60.0;
/// The rate is measured over the last minute of readings, and only once they span ten seconds.
const RATE_WINDOW: Duration = Duration::from_secs(60);
const RATE_MIN_SPAN: Duration = Duration::from_secs(10);

/// Where a step with nothing to report but the clock stands, 0 to 1: elapsed time against its weight, straight up to the
/// knee, then ever slower towards the cap without reaching it, so a step that overruns its weight still creeps. A hard stop
/// at the cap froze the bar for as long as the step overran (the 2.2 GB pull, 2026-10-12: 53% for nineteen minutes, which
/// the workspace read as the app being gone). Past the knee the gap left to the cap halves once the step has run on by
/// twice that gap (in weights). Pure.
fn approach(x: f64, knee: f64, cap: f64) -> f64 {
    if x <= knee {
        return x.max(0.0);
    }
    let gap = cap - knee;
    cap - gap / (1.0 + (x - knee) / (2.0 * gap))
}

/// The sandbox image's bytes, while ic reports them.
#[derive(Debug, Clone, PartialEq)]
struct Download {
    /// Bytes in, never allowed to fall.
    done: f64,
    total: f64,
    /// Where the running step stood when the first reading came, and the bytes in by then: the bytes still to come draw
    /// the rest of the step from there, so a reading that arrives after the clock had moved the bar on never holds it.
    base: f64,
    from: f64,
    /// The readings of the last minute, oldest first.
    samples: Vec<(Instant, f64)>,
    /// When the last byte came.
    complete: Option<Instant>,
}

impl Download {
    fn fraction(&self, now: Instant) -> f64 {
        if let Some(complete) = self.complete {
            let loading = secs(complete, now) / LOAD_SECONDS;
            return DOWNLOAD_CAP + (LOADED_CAP - DOWNLOAD_CAP) * approach(loading, 0.5, 1.0);
        }
        let share = (self.done - self.from) / (self.total - self.from).max(1.0);
        self.base + (DOWNLOAD_CAP - self.base) * share.clamp(0.0, 1.0)
    }

    /// Bytes per second over the last minute of readings; none until they span enough time, or while none arrive.
    fn rate(&self) -> Option<f64> {
        let ((first, from), (last, to)) = (self.samples.first()?, self.samples.last()?);
        if last.saturating_duration_since(*first) < RATE_MIN_SPAN {
            return None;
        }
        Some((to - from) / secs(*first, *last)).filter(|rate| *rate > 0.0)
    }
}

fn secs(from: Instant, to: Instant) -> f64 {
    to.saturating_duration_since(from).as_secs_f64()
}

/// One step of the plan as the page draws it: its phase, which it names (setupPlan.ts), how it stands, and its share of
/// the whole plan (0 to 1), so the bar is drawn in the plan's own proportions.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct StepShown {
    pub phase: &'static str,
    /// `done`, `running`, `waiting` (still to come), or `stopped`: never reached by a run that ended short.
    pub state: &'static str,
    pub share: f64,
}

/// The pull's bytes, while the run goes on and ic reports them.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bytes {
    pub done: f64,
    pub total: f64,
    /// All of them are in, and Docker is loading the image.
    pub loading: bool,
    #[serde(skip)]
    pub per_second: Option<f64>,
}

/// The bar as it is drawn and reported.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BarShown {
    pub steps: Vec<StepShown>,
    pub percent: f64,
    /// The running step's own sentence, as the run said it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remaining_seconds: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub download: Option<Bytes>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Bar {
    run: Progress,
    detail: String,
    download: Option<Download>,
    pub started: Instant,
    pub step_started: Instant,
    /// Never allowed to fall, since docker's reported totals can grow mid-pull.
    percent: f64,
    /// Where an earlier attempt of the same setup left the bar: this one draws the rest of the way from there. A run that
    /// stops on a question and is started again re-examines the machine from the top, and a bar that dropped from 10% back
    /// to nothing read as the work just done being thrown away.
    floor: f64,
    ended: Option<bool>,
}

impl Bar {
    pub fn start(plan: Vec<SetupStep>, floor: f64, now: Instant) -> Bar {
        Bar {
            run: Progress::on(plan),
            detail: String::new(),
            download: None,
            started: now,
            step_started: now,
            percent: floor,
            floor,
            ended: None,
        }
    }

    /// One line of the run folded in.
    pub fn hear(&mut self, stream: Stream, line: &Line, now: Instant) {
        let before = self.run.index;
        self.run.hear(stream, line);
        match &line.event {
            Some(Event::Step { said, .. }) => {
                self.detail.clone_from(said);
                if self.run.index != before {
                    self.step_started = now;
                    self.download = None;
                }
            }
            Some(Event::Bytes { done, total, .. }) if *total > 0 => {
                self.read_bytes((*done).min(*total) as f64, *total as f64, now);
            }
            // Docker's own pull after ic's bytes: its layers are the progress now (setup_progress.rs).
            Some(Event::Layer { .. }) => self.download = None,
            _ => return,
        }
        self.tick(now);
    }

    /// The bar between lines.
    pub fn tick(&mut self, now: Instant) {
        if self.ended.is_none() {
            self.percent = self.percent.max(self.percent_now(now));
        }
    }

    /// The run ended: the bar stops, and the estimate goes.
    pub fn end(&mut self, ok: bool) {
        self.ended = Some(ok);
        if ok {
            self.percent = 100.0;
        }
    }

    /// One of ic's readings: the first bases the bytes where the step already stood, every later one adds a sample, and
    /// one that says less than the last (a restarted fetch) never takes the bar back.
    fn read_bytes(&mut self, done: f64, total: f64, now: Instant) {
        let complete = (done >= total).then_some(now);
        let held = self.download.take().filter(|held| held.total == total);
        self.download = Some(match held {
            None => Download {
                done,
                total,
                base: self.fraction(now).min(DOWNLOAD_CAP),
                from: done,
                samples: vec![(now, done)],
                complete,
            },
            Some(mut held) => {
                held.done = held.done.max(done);
                held.samples.push((now, held.done));
                held.samples
                    .retain(|(at, _)| now.saturating_duration_since(*at) <= RATE_WINDOW);
                held.complete = held.complete.or((held.done >= total).then_some(now));
                held
            }
        });
    }

    fn weight(&self) -> f64 {
        self.run
            .index
            .map_or(0.0, |at| f64::from(self.run.plan[at].weight))
    }

    /// How far through the running step: ic's bytes if any, else docker's layers, else the clock. Always short of the end,
    /// since only the run's own line marks a step done.
    fn fraction(&self, now: Instant) -> f64 {
        if let Some(download) = &self.download {
            return download.fraction(now);
        }
        let layers = &self.run.layers;
        if !layers.is_empty() {
            return layers.values().map(|share| f64::from(*share)).sum::<f64>()
                / layers.len() as f64;
        }
        let weight = self.weight();
        if weight <= 0.0 {
            return 0.0;
        }
        approach(secs(self.step_started, now) / weight, 0.6, 0.9)
    }

    fn percent_now(&self, now: Instant) -> f64 {
        let whole = f64::from(self.run.total());
        let Some(index) = self.run.index.filter(|_| whole > 0.0) else {
            return self.floor;
        };
        let behind: u32 = self.run.plan[..index].iter().map(|step| step.weight).sum();
        let inside = self.weight() * self.fraction(now);
        // Capped below 100: only the exit says a run is actually finished.
        (self.floor + (100.0 - self.floor) * ((f64::from(behind) + inside) / whole)).min(99.0)
    }

    /// How much of THIS attempt's share of the bar (from its floor up) is behind it: what pace and estimate measure.
    fn own_share(&self) -> f64 {
        ((self.percent - self.floor) / (100.0 - self.floor).max(1.0)).max(0.0)
    }

    /// This machine's seconds per unit of weight so far, held near the nominal one: the first seconds of a run barely
    /// measure anything.
    fn pace(&self, now: Instant) -> f64 {
        let consumed = self.own_share() * f64::from(self.run.total());
        if consumed <= 0.0 {
            return 1.0;
        }
        (secs(self.started, now) / consumed).clamp(0.4, 4.0)
    }

    /// Seconds left: the pull's own bytes at their measured rate when it has them, then Docker's load, and the weight still
    /// ahead at this machine's pace for everything else. None before anything started and once everything ended, where a
    /// countdown would be inventing a number.
    fn seconds_left(&self, now: Instant) -> Option<f64> {
        let index = self.run.index.filter(|_| self.ended.is_none())?;
        let pull = self
            .download
            .as_ref()
            .filter(|download| download.complete.is_none())
            .and_then(|download| Some((download.total - download.done) / download.rate()?));
        Some(match pull {
            Some(pull) => {
                let after: u32 = self.run.plan[index + 1..]
                    .iter()
                    .map(|step| step.weight)
                    .sum();
                pull + LOAD_SECONDS + f64::from(after) * self.pace(now)
            }
            None => f64::from(self.run.total()) * (1.0 - self.own_share()) * self.pace(now),
        })
    }

    pub fn percent(&self) -> f64 {
        self.percent.round()
    }

    /// The step the run is on, by its phase, and its place among them; none before the run has said where it is.
    pub fn phase(&self) -> Option<&'static str> {
        self.run.index.map(|at| self.run.plan[at].phase.id())
    }

    pub fn position(&self) -> Option<(usize, usize)> {
        let index = self.run.index.filter(|_| self.ended.is_none())?;
        Some((index + 1, self.run.plan.len()))
    }

    /// Docker's layers heard in the running step.
    pub fn layers(&self) -> usize {
        self.run.layers.len()
    }

    /// Whether the run is on the pull, still going.
    pub fn pulling(&self) -> bool {
        self.ended.is_none() && self.phase() == Some("pulling-image")
    }

    pub fn shown(&self, now: Instant) -> BarShown {
        let whole = f64::from(self.run.total()).max(1.0);
        let state = |at: usize| match (self.run.index, self.ended) {
            (_, Some(true)) => "done",
            (Some(index), _) if at < index => "done",
            (_, Some(false)) => "stopped",
            (Some(index), None) if at == index => "running",
            _ => "waiting",
        };
        let steps = self.run.plan.iter().enumerate();
        BarShown {
            steps: steps
                .map(|(at, step)| StepShown {
                    phase: step.phase.id(),
                    state: state(at),
                    share: f64::from(step.weight) / whole,
                })
                .collect(),
            percent: self.percent(),
            detail: Some(self.detail.clone()).filter(|said| {
                !said.is_empty() && self.ended.is_none() && self.run.index.is_some()
            }),
            remaining_seconds: self.seconds_left(now).map(f64::round),
            download: self
                .download
                .as_ref()
                .filter(|_| self.ended.is_none())
                .map(|download| Bytes {
                    done: download.done,
                    total: download.total,
                    loading: download.complete.is_some(),
                    per_second: download.rate(),
                }),
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use intentic_ic_client::{setup_plan, SetupInput, SetupPhase};

    const MIB: f64 = 1024.0 * 1024.0;

    pub(crate) fn hear(bar: &mut Bar, said: &str, at: Instant) {
        bar.hear(Stream::Stdout, &Line::read(said), at);
    }

    pub(crate) fn after(start: Instant, ms: u64) -> Instant {
        start + Duration::from_millis(ms)
    }

    pub(crate) fn plan_of(steps: &[(SetupPhase, u32)]) -> Vec<SetupStep> {
        steps
            .iter()
            .map(|(phase, weight)| SetupStep {
                phase: *phase,
                weight: *weight,
            })
            .collect()
    }

    fn windows_plan() -> Vec<SetupStep> {
        setup_plan(SetupInput {
            windows: true,
            ..SetupInput::default()
        })
    }

    /// The pull under way since `at` milliseconds, the step before it done.
    pub(crate) fn pulling(start: Instant, at: u64) -> Bar {
        let plan = plan_of(&[
            (SetupPhase::ClaimingCode, 5),
            (SetupPhase::PullingImage, 240),
            (SetupPhase::StartingSandbox, 25),
        ]);
        let mut bar = Bar::start(plan, 0.0, start);
        hear(&mut bar, "intentic: [claiming-code] redeeming", start);
        hear(
            &mut bar,
            "intentic: [pulling-image] using the image",
            after(start, at),
        );
        bar
    }

    /// ic's own line for the bytes in so far, as this app has it speak (commands.rs `EVENTS_ENV`).
    pub(crate) fn reading(mb: u64) -> String {
        let said = format!("downloading the sandbox image: {mb} of 2200 MB (8.0 MB/s)");
        Event::Bytes {
            done: mb * 1024 * 1024,
            total: 2200 * 1024 * 1024,
            said,
        }
        .wire()
    }

    /* A RE-RUN'S BAR. */

    #[test]
    fn a_rerun_starts_where_the_last_attempt_left_the_bar_and_only_rises() {
        let start = Instant::now();
        assert_eq!(Bar::start(windows_plan(), 0.0, start).percent(), 0.0);
        let mut bar = Bar::start(windows_plan(), 10.0, start);
        assert_eq!(bar.percent(), 10.0);
        hear(&mut bar, "intentic: [fetching-ic] fetching", start);
        let first = bar.percent;
        // The step that sat at the very start of the first attempt's bar is now drawn from 10%, not from 0%.
        assert!(first >= 10.0);
        hear(
            &mut bar,
            "intentic: [installing-docker] installing",
            after(start, 1_000),
        );
        bar.tick(after(start, 60_000));
        assert!(bar.percent > first && bar.percent < 100.0);
    }

    #[test]
    fn a_floor_moves_the_bar_and_not_the_estimate() {
        let start = Instant::now();
        let measure = |floor: f64| {
            let plan = plan_of(&[(SetupPhase::Preflight, 100), (SetupPhase::Verifying, 100)]);
            let mut bar = Bar::start(plan, floor, start);
            hear(&mut bar, "intentic: [preflight] starting", start);
            let at = after(start, 40_000);
            bar.tick(at);
            (
                bar.percent(),
                bar.shown(at).remaining_seconds,
                bar.fraction(at),
            )
        };
        // Forty seconds of a 200-second plan leaves 160, whether its bar began at 0% or at 60%.
        assert_eq!(measure(0.0), (20.0, Some(160.0), 0.4));
        assert_eq!(measure(60.0), (68.0, Some(160.0), 0.4));
    }

    /* THE PULL, AS ITS BYTES COME IN (2026-10-12): a 2.2 GB image fetched by ic's cache, which says how many bytes it has
     * every two seconds. The bar used to read none of it, and stood at 53% for nineteen minutes while they came. */

    #[test]
    fn every_reading_moves_the_bar_even_after_the_clock_had_moved_it_on() {
        let start = Instant::now();
        let mut bar = pulling(start, 1_000);
        // Three minutes of the clock alone, well past where the weight said the pull would be over.
        bar.tick(after(start, 181_000));
        let mut previous = bar.percent;
        for at in 0..21 {
            hear(
                &mut bar,
                &reading(100 + at * 100),
                after(start, 183_000 + at * 2_000),
            );
            assert!(bar.percent > previous);
            previous = bar.percent;
        }
        assert_eq!(
            bar.shown(after(start, 223_000)).download,
            Some(Bytes {
                done: 2100.0 * MIB,
                total: 2200.0 * MIB,
                loading: false,
                per_second: Some(50.0 * MIB),
            })
        );
    }

    #[test]
    fn what_is_left_is_timed_by_the_rate_and_not_by_the_steps_weight() {
        let start = Instant::now();
        let left = |readings: [u64; 4]| {
            let mut bar = pulling(start, 0);
            for (index, mb) in readings.into_iter().enumerate() {
                hear(&mut bar, &reading(mb), after(start, index as u64 * 10_000));
            }
            let shown = bar.shown(after(start, 30_000));
            (
                shown.download.unwrap().per_second.unwrap(),
                shown.remaining_seconds.unwrap(),
            )
        };
        // 10 MB/s: 1700 MB left is 170 s, then Docker's load, then the one short step after.
        let (rate, fast) = left([200, 300, 400, 500]);
        assert_eq!(rate, 10.0 * MIB);
        assert!((170.0 + 60.0 + 25.0 * 0.4..=170.0 + 60.0 + 25.0 * 4.0).contains(&fast));
        // 2 MB/s: the same position, far past anything the 240-second weight could say.
        assert!(left([200, 220, 240, 260]).1 > (2200.0 - 260.0) / 2.0);
    }

    #[test]
    fn no_rate_is_said_until_the_readings_span_ten_seconds() {
        let start = Instant::now();
        let mut bar = pulling(start, 0);
        hear(&mut bar, &reading(200), start);
        hear(&mut bar, &reading(220), after(start, 4_000));
        let shown = bar.shown(after(start, 4_000));
        assert_eq!(shown.download.unwrap().per_second, None);
    }

    #[test]
    fn once_all_in_the_step_is_dockers_load_which_creeps_and_never_reaches_its_end() {
        let start = Instant::now();
        let mut bar = pulling(start, 0);
        hear(&mut bar, &reading(2100), start);
        hear(&mut bar, &reading(2200), after(start, 2_000));
        assert!(bar.shown(after(start, 2_000)).download.unwrap().loading);
        let at = |seconds: u64| bar.fraction(after(start, seconds * 1_000));
        assert!(at(10) >= 0.9);
        assert!(at(600) > at(120));
        assert!(at(3_600) < 0.98);
    }

    #[test]
    fn the_bytes_belong_to_the_pull_and_give_way_to_dockers_own_layers() {
        let start = Instant::now();
        let mut bar = pulling(start, 0);
        hear(&mut bar, &reading(812), start);
        let mut taken_over = bar.clone();
        hear(
            &mut bar,
            "intentic: [starting-sandbox] starting",
            after(start, 1_000),
        );
        assert_eq!(bar.shown(after(start, 1_000)).download, None);
        hear(
            &mut taken_over,
            "6e3729cf69e0: Pull complete",
            after(start, 1_000),
        );
        assert_eq!(taken_over.shown(after(start, 1_000)).download, None);
        assert_eq!(taken_over.layers(), 1);
    }

    /* A STEP WITH NOTHING BUT THE CLOCK TO GO BY. */

    #[test]
    fn the_clock_runs_straight_to_the_knee_then_creeps_without_reaching_the_cap() {
        for x in [0.0, 0.4, 0.6] {
            assert_eq!(approach(x, 0.6, 0.9), x);
        }
        let mut last = 0.6;
        for x in [1.0, 2.0, 4.0, 8.0, 60.0] {
            let now = approach(x, 0.6, 0.9);
            assert!(now > last && now < 0.9);
            last = now;
        }
    }

    #[test]
    fn the_bar_keeps_moving_long_after_the_steps_weight_has_run_out() {
        let start = Instant::now();
        // The pull with no bytes and no layers, as a Docker that prints neither would leave it.
        let at = |minutes: u64| {
            let mut bar = pulling(start, 0);
            bar.tick(after(start, minutes * 60_000));
            bar.percent
        };
        assert!(at(20) > at(10));
        assert!(at(40) - at(20) >= 1.0);
        assert!(at(40) < at(0) + 100.0 * 240.0 * 0.9 / 270.0);
    }

    /* HOW THE STEPS STAND. */

    #[test]
    fn a_run_that_ended_short_leaves_its_steps_stopped_and_one_that_ended_well_done() {
        let start = Instant::now();
        let states = |bar: &Bar| {
            bar.shown(start)
                .steps
                .iter()
                .map(|step| step.state)
                .collect::<Vec<_>>()
        };
        let mut bar = pulling(start, 0);
        assert_eq!(states(&bar), ["done", "running", "waiting"]);
        assert_eq!(bar.position(), Some((2, 3)));
        assert_eq!(bar.shown(start).detail.as_deref(), Some("using the image"));
        let mut done = bar.clone();
        done.end(true);
        assert_eq!((states(&done), done.percent()), (vec!["done"; 3], 100.0));
        let stood = bar.percent;
        bar.end(false);
        assert_eq!(states(&bar), ["done", "stopped", "stopped"]);
        assert_eq!((bar.percent, bar.position()), (stood, None));
        let shown = bar.shown(start);
        assert_eq!((shown.remaining_seconds, shown.detail), (None, None));
    }
}
