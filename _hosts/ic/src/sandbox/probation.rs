use std::path::Path;

use serde_json::{json, Value};

use crate::docker::{self, Presence};
use crate::health::{CRASH_LOOP_RESTARTS, HEALTH_URL};
use crate::logfile::Log;
use crate::record::{self, ChannelRecord, Phase, Pin, Swap};
use crate::sandbox::ledger::{self, Ledger};
use crate::sandbox::lock::{self, Wait};
use crate::sandbox::outcome::{self, Kind, Outcome};
use crate::sandbox::recreate::{self, Mode, Preflight};
use crate::sandbox::{container_of, copied, live_slugs, mirror, now_ms, parked_of};
use crate::util::Result;

/* THE WAY BACK DOES NOT NEED THE SANDBOX.

After a swap the old container stays parked, stopped and ready, for a probation period. `ic sandbox watch` looks at the
new version and, when it keeps crashing, never becomes ready, cannot convert the stored files or loses the tunnel the
old one had, puts the old container back by itself: a rename and a start, no download, no build, nothing asked of the
broken daemon. The machine agent runs it every minute while a new version may still fail, and every ten minutes once it
has settled or while it is stopped (swaps.rs). Without an agent, every ic run that touches the sandbox finishes what an
interrupted one left. The same look finishes a swap that died halfway (Ctrl-C, a closed SSH session, an agent restart, a
reboot): the record says a cutover was in flight, and what is on docker says how far it got. */

/* THE POLICY NUMBERS AND THE RULE BELOW ARE THE CONTRACT'S TOO. Hosted sandboxes (Fly) have no ic beside them: the
platform's api watches a new image there by the same rule (`judgeProbation`, `probationStep` and `UPDATE_PROBATION` in
_shared/sandbox-contract/src/state/update-probation.ts). ic owns it; golden/update-probation.json holds each number and
each case, and the tests at the foot of this file build every one. A number changes here, there and in the golden
together. */

/// How long the parked container is kept after a swap. `IC_PROBATION_SECONDS` shortens it for the nightly drill.
const PROBATION_SECS: u64 = 24 * 60 * 60;
/// How long a new version may stay not-ready, unreachable or silent before that counts against it. Longer than any
/// healthy first boot (state conversions, a cold cache), which the swap's own health check already waited through.
const GRACE_SECS: u64 = 10 * 60;
/// An open state journal is a boot still converting; past this it is a boot that will not finish.
const JOURNAL_SECS: u64 = 15 * 60;
/// How long past the grace a tunnel the old version had may still read as checking before that counts against it.
const TUNNEL_EXTRA_SECS: u64 = 5 * 60;
/// Consecutive failed looks that end a probation in a rollback: the agent looks every minute after one that failed, so
/// about three minutes of a version that is plainly down, never one bad answer.
const STRIKES: u32 = 3;
/// Container restarts that are a crash loop on their own, whatever the daemon says.
const RESTARTS: u64 = CRASH_LOOP_RESTARTS as u64;
/// Daemon restarts inside a running container (netd restarts a crashed daemon without the container stopping)
/// that are a crash loop on their own.
const DAEMON_RESTARTS: u32 = CRASH_LOOP_RESTARTS;

/// Why the last boot failed, left by the daemon that failed (its bootFailureDocument, boot-failure.ts).
pub const BOOT_FAILURE_FILE: &str = "/history/boot-failure.json";
/// The daemon's boot marker, claimed by every boot (its boot-marker.ts MARKER_FILE, under its logs).
pub const DAEMON_EXIT_FILE: &str = "/history/logs/daemon-exit.json";

/// How often an ic run doing a cutover says it is alive, and how long without that before its cutover counts as
/// interrupted. The gap is several beats wide: a heartbeat is a record write and a `docker cp`, and a busy machine is
/// allowed to be slow at both.
pub(crate) const HEARTBEAT_SECS: u64 = 15;
pub(crate) const STALE_MS: u64 = 90_000;
/// How far ahead of this computer's clock a heartbeat may be and still count.
const AHEAD_MS: u64 = 24 * 60 * 60 * 1000;

/// Whether a cutover the record names is being done right now by a live ic run (its own heartbeat is fresh), which
/// nothing else may finish or undo under it. A record with no heartbeat is judged by when the cutover began. Pure.
///
/// The ONE rule: other processes on this computer (the machine agent's restarts, upgrades and keeper) ask `ic sandbox
/// swaps --json` (swaps.rs) for this verdict instead of reading the record and judging it themselves.
///
/// A beat from later today reads as just now, since a clock can be set back. One from further ahead is none: the record's
/// copy on the sandbox's volume is the sandbox's to write, and a beat dated next year would refuse every swap until then.
pub fn cutover_in_progress(swap: &Swap, now: u64) -> bool {
    let beat = swap.alive.unwrap_or(swap.at);
    swap.phase == Phase::Cutover
        && now.saturating_sub(beat) < STALE_MS
        && beat.saturating_sub(now) < AHEAD_MS
}

/// The heartbeat of a cutover in flight, on a thread of its own: every few seconds, while the record still names this
/// cutover, it stamps `swap_alive` and copies the record to the sandbox's volume. Stopped (joined) before the flow
/// writes the record that settles the swap, so a late beat can never write a finished swap back as in flight.
pub struct Heartbeat {
    pulse: crate::util::Pulse,
}

impl Heartbeat {
    pub fn start(slug: &str, at: u64) -> Heartbeat {
        let slug = slug.to_string();
        let pulse =
            crate::util::Pulse::start(std::time::Duration::from_secs(HEARTBEAT_SECS), move || {
                let Ok(record) = record::read(&slug) else {
                    return true;
                };
                let Some(swap) = record
                    .swap
                    .clone()
                    .filter(|swap| swap.phase == Phase::Cutover && swap.at == at)
                else {
                    return false;
                };
                let beat = ChannelRecord {
                    swap: Some(Swap {
                        alive: Some(now_ms()),
                        ..swap
                    }),
                    ..record
                };
                if record::write(&slug, &beat).is_ok() {
                    mirror::push(&slug);
                }
                true
            });
        Heartbeat { pulse }
    }

    /// Idempotent: the flow stops it on whichever path it leaves the cutover by. Returns once a beat under way is
    /// written, so none lands after.
    pub fn stop(&mut self) {
        self.pulse.stop();
    }
}

fn seconds_env(name: &str, default: u64) -> u64 {
    std::env::var(name)
        .ok()
        .and_then(|value| value.trim().parse().ok())
        .unwrap_or(default)
}

/// The probation length in milliseconds; 0 turns it off (the parked container is removed once the swap passes).
pub fn probation_ms() -> u64 {
    seconds_env("IC_PROBATION_SECONDS", PROBATION_SECS) * 1000
}

fn grace_ms() -> u64 {
    seconds_env("IC_WATCH_GRACE_SECONDS", GRACE_SECS) * 1000
}

/* A SETTLED PROBATION DOES NOT KEEP A SANDBOX AWAKE (2026-11-29). The keeper's sleep used to refuse every sandbox on
probation, which lasts a day, and the automatic update installs each release the moment an unused sandbox is quiet: with
releases less than a day apart, rog's unused sandboxes went from one probation into the next and never slept. Only the
first minutes of a probation can still be waiting on the new version (judge: the grace, a conversion's limit, a tunnel's
extra minutes); past them, with no strike standing, it has proven it starts, and a sleep is safe. The watch reads a
sandbox asleep as one stopped on purpose (Look::held), a probation that runs out meanwhile keeps the version, and a wake
is a start through ic, which restarts_seen never counts as a crash. */

/// Whether a swap is a probation whose new version is past every look that could still be pending on it, with no strike
/// standing: one that may sleep. Pure.
pub fn settled_with(swap: &Swap, now: u64, grace_ms: u64) -> bool {
    let settling = (grace_ms + TUNNEL_EXTRA_SECS * 1000).max(JOURNAL_SECS * 1000);
    swap.phase == Phase::Probation && swap.strikes == 0 && now.saturating_sub(swap.at) >= settling
}

/// `settled_with` at this machine's grace.
pub fn settled(swap: &Swap, now: u64) -> bool {
    settled_with(swap, now, grace_ms())
}

/// Whether a look finds the sandbox stopped on purpose, by its owner's stop or the keeper's sleep: nothing to judge.
/// Pure.
pub fn stopped_on_purpose(record: &ChannelRecord) -> bool {
    record.held || record.asleep
}

/// "3 h 20 min", "12 min": how long is left of a probation, for a person.
pub fn remaining(until: u64) -> String {
    let minutes = until.saturating_sub(now_ms()) / 60_000;
    match minutes {
        0 => "less than a minute".to_string(),
        m if m < 60 => format!("{m} min"),
        m => format!("{} h {} min", m / 60, m % 60),
    }
}

/// What one look at the new version found.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Look {
    pub running: bool,
    pub restarting: bool,
    pub restarts: u64,
    /// `/health` answered with a document.
    pub answered: bool,
    /// `boot.ready` (or an older daemon's top-level `ready`); None from a daemon that reports neither.
    pub ready: Option<bool>,
    /// `state.journal`: open, none, failed.
    pub journal: Option<String>,
    /// `reach.state`: off, checking, reachable, unreachable.
    pub reach: Option<String>,
    /// What the daemon wrote to /history/boot-failure.json, when it wrote it after the swap began.
    pub boot_failure: Option<String>,
    /// When the daemon last started, off its boot marker (/history/logs/daemon-exit.json).
    pub daemon_started: Option<u64>,
    /// PID 1's start ticks from the same boot marker: changes when Docker restarts the container.
    pub container_start_ticks: Option<u64>,
    /// How many times the probation has seen that daemon start again (restarts_seen).
    pub daemon_restarts: u32,
    /// netd's own word that the daemon keeps crashing (health::crashing): three restarts in ten minutes, and down now.
    /// It sees a daemon that dies before it writes its boot marker (a module it cannot load), which `daemon_restarts`
    /// never can.
    pub crash_loop: Option<String>,
    /// It was stopped on purpose: by its owner (`ic sandbox stop`, or a stop the fix engine saw made outside ic), the
    /// record's `held`, or put to sleep by the keeper, its `asleep` (stopped_on_purpose).
    pub held: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Verdict {
    /// Healthy: the strikes start over.
    Healthy,
    /// Too early to hold anything against it.
    Pending,
    /// One failed look.
    Strike(String),
    /// Nothing to wait for: go back now.
    Fail(String),
}

/// The judgement, pure over one look, the swap and the clock.
pub fn judge(look: &Look, swap: &Swap, now: u64, grace_ms: u64) -> Verdict {
    let since = now.saturating_sub(swap.at);
    let late = since >= grace_ms;
    // Stopped on purpose (by its owner, or asleep): there is nothing to judge, and going back would start a sandbox
    // nobody asked to start. Judged again once it runs; a probation that ends meanwhile keeps the version
    // (judge_probation).
    if look.held && !look.running && !look.restarting {
        return Verdict::Pending;
    }
    if let Some(error) = &look.boot_failure {
        return Verdict::Fail(format!("the new version could not start: {error}"));
    }
    if look.journal.as_deref() == Some("failed") {
        return Verdict::Fail(
            "the new version could not convert this sandbox's stored files; it put them back as they were".to_string(),
        );
    }
    if look.daemon_restarts >= DAEMON_RESTARTS {
        return Verdict::Fail(format!(
            "the new version's daemon kept crashing ({} restarts)",
            look.daemon_restarts
        ));
    }
    if let Some(looping) = &look.crash_loop {
        return Verdict::Fail(format!("the new version's daemon kept crashing: {looping}"));
    }
    if !look.running || look.restarting {
        if look.restarts >= RESTARTS {
            return Verdict::Fail(format!(
                "the new version kept crashing ({} restarts)",
                look.restarts
            ));
        }
        return Verdict::Strike("the new version's container is not running".to_string());
    }
    if !look.answered {
        return if late {
            Verdict::Strike("the new version's daemon is not answering".to_string())
        } else {
            Verdict::Pending
        };
    }
    if look.journal.as_deref() == Some("open") {
        return if since >= JOURNAL_SECS * 1000 {
            Verdict::Strike(
                "the new version is still converting stored files after 15 minutes".to_string(),
            )
        } else {
            Verdict::Pending
        };
    }
    if look.ready == Some(false) {
        return if late {
            Verdict::Strike("the new version never finished starting up".to_string())
        } else {
            Verdict::Pending
        };
    }
    // Held only to a tunnel the old version had: a sandbox reached on loopback alone has none to lose.
    if swap.reach.as_deref() == Some("reachable") {
        match look.reach.as_deref() {
            Some("unreachable") if late => {
                return Verdict::Strike(
                    "the new version cannot be reached through its tunnel".to_string(),
                );
            }
            Some("checking") if since >= grace_ms + TUNNEL_EXTRA_SECS * 1000 => {
                return Verdict::Strike("the new version's tunnel never came up".to_string());
            }
            Some("unreachable" | "checking") => return Verdict::Pending,
            _ => {}
        }
    }
    Verdict::Healthy
}

/// What the watch does with a verdict.
#[derive(Clone, Debug, PartialEq)]
pub enum Step {
    /// Go back to the parked version.
    RollBack(String),
    /// Keep watching, with the strikes as they now stand (and the reason, when this look was a strike).
    Watch {
        strikes: u32,
        reason: Option<String>,
    },
    /// The probation is over and the new version stays.
    Keep,
}

/// The decision over a verdict, the strikes so far and whether the probation has run out. Pure.
pub fn step(verdict: Verdict, strikes: u32, over: bool) -> Step {
    match verdict {
        Verdict::Fail(reason) => Step::RollBack(reason),
        Verdict::Strike(reason) if strikes + 1 >= STRIKES => Step::RollBack(reason),
        Verdict::Strike(reason) => Step::Watch {
            strikes: strikes + 1,
            reason: Some(reason),
        },
        Verdict::Healthy | Verdict::Pending if over => Step::Keep,
        Verdict::Healthy => Step::Watch {
            strikes: 0,
            reason: None,
        },
        Verdict::Pending => Step::Watch {
            strikes,
            reason: None,
        },
    }
}

/// One look at `container`, through docker alone: its state, its `/health`, and the boot failure its daemon left. Err with
/// why when the engine did not answer the state read or the health exec: that is nothing known about the new version, and
/// is never held against it (a stuck engine reads exactly like a dead container otherwise).
pub fn look(container: &str, swap_at: u64) -> std::result::Result<Look, String> {
    let mut found = Look::default();
    if let Some(state) = docker::container_read(
        container,
        "{{.State.Running}} {{.State.Restarting}} {{.RestartCount}}",
    )? {
        let mut fields = state.split_whitespace();
        found.running = fields.next() == Some("true");
        found.restarting = fields.next() == Some("true");
        found.restarts = fields
            .next()
            .and_then(|count| count.parse().ok())
            .unwrap_or(0);
    }
    if found.running {
        found.crash_loop = crate::health::crashing(container);
        if let Some(health) =
            docker::exec_read(container, &["curl", "-sf", "-m", "10", HEALTH_URL])?
                .and_then(|body| serde_json::from_str::<Value>(&body).ok())
        {
            found.answered = true;
            found.ready = health
                .get("boot")
                .and_then(|boot| boot.get("ready"))
                .or_else(|| health.get("ready"))
                .and_then(Value::as_bool);
            found.journal = health["state"]["journal"].as_str().map(str::to_string);
            found.reach = health["reach"]["state"].as_str().map(str::to_string);
        }
    }
    found.boot_failure = boot_failure_since(container, swap_at);
    let marker = file_json(container, DAEMON_EXIT_FILE);
    found.daemon_started = marker.as_ref().and_then(daemon_started_of);
    found.container_start_ticks = marker.as_ref().and_then(container_start_ticks_of);
    Ok(found)
}

/// When `container`'s daemon last started, off its boot marker on the volume.
pub fn daemon_started(container: &str) -> Option<u64> {
    file_json(container, DAEMON_EXIT_FILE).and_then(|marker| daemon_started_of(&marker))
}

/// When the daemon last started, off its boot marker. Pure.
pub fn daemon_started_of(marker: &Value) -> Option<u64> {
    marker["startedAt"].as_u64()
}

/// When the marker's container PID 1 started. Pure.
pub fn container_start_ticks_of(marker: &Value) -> Option<u64> {
    marker["containerStartTicks"].as_u64()
}

/// A small JSON file off the sandbox's volume, whether or not its container is running.
fn file_json(container: &str, path: &str) -> Option<Value> {
    let text = copied::text(container, path).ok().flatten()?;
    serde_json::from_str(&text).ok()
}

/// The daemon start this look saw, folded into what the probation already knew: a start the watch has not seen
/// before, after one it had, is a restart, unless the container identity changed or ic started or restarted the
/// sandbox since the start it had seen (`by_ic`, the ledger's latest, at a moment power.rs takes BEFORE it acts, so it
/// falls between the two starts it explains and never explains a later one). A host/container restart, a person's
/// restart, or the keeper's is not a daemon crash.
/// A restart is in the ledger before it is made. A start from a stop is written there only after docker was asked for
/// it (2026-12-24, power.rs), so a look can come before the entry: that start gave the container a new PID 1, and the
/// changed start ticks explain it without the ledger. Pure.
pub fn restarts_seen(
    swap: &Swap,
    started: Option<u64>,
    container_start_ticks: Option<u64>,
    by_ic: Option<u64>,
) -> (Option<u64>, Option<u64>, u32) {
    let container_restarted = match (swap.container_start_ticks, container_start_ticks) {
        (Some(before), Some(now)) => before != now,
        // A probation record written by an older ic has no container identity yet. Learn the current one without
        // counting its first observed change as a daemon crash.
        (None, Some(_)) => swap.daemon_start.is_some(),
        _ => false,
    };
    let next_container_start = container_start_ticks.or(swap.container_start_ticks);
    match (swap.daemon_start, started) {
        (Some(before), Some(now)) if now != before && now >= swap.at => {
            let explained = container_restarted || by_ic.is_some_and(|at| at > before);
            (
                Some(now),
                next_container_start,
                swap.daemon_restarts + u32::from(!explained),
            )
        }
        (None, Some(now)) => (Some(now), next_container_start, swap.daemon_restarts),
        (known, _) => (known, next_container_start, swap.daemon_restarts),
    }
}

/// The latest start or restart made through ic (`ic sandbox start|restart`, by a person or the keeper), off the
/// sandbox's own ledger (ledger.rs), in the container's clock. None when ic has made none.
pub fn ic_started_at(ledger: &Ledger) -> Option<u64> {
    [ledger::RESTART, ledger::START]
        .iter()
        .filter_map(|kind| ledger.entries.get(*kind).map(|entry| entry.last))
        .filter(|at| *at > 0)
        .max()
}

/// The error the daemon recorded on /history/boot-failure.json, when it recorded it after `since`. `docker cp` reads
/// it off a container that is not running too, which is the state a crash-looping one is often found in.
pub fn boot_failure_since(container: &str, since: u64) -> Option<String> {
    file_json(container, BOOT_FAILURE_FILE).and_then(|failure| boot_failure_of(&failure, since))
}

/// The first line of the error a boot-failure record names, when it was recorded at or after `since`. Pure.
pub fn boot_failure_of(failure: &Value, since: u64) -> Option<String> {
    failure["at"]
        .as_u64()
        .is_some_and(|at| at >= since)
        .then(|| {
            failure["error"]
                .as_str()
                .unwrap_or("it gave no reason")
                .lines()
                .next()
                .unwrap_or("")
                .to_string()
        })
}

/// What `watch` did to one sandbox, for the agent (`--json`) and a person.
#[derive(Clone, Debug, PartialEq)]
pub struct Report {
    pub slug: String,
    pub action: &'static str,
    pub reason: Option<String>,
    /// The line saying this side acted on a sandbox whose keeping side has fallen silent (side.rs).
    pub adopted: Option<String>,
}

impl Report {
    fn new(slug: &str, action: &'static str, reason: Option<String>) -> Report {
        Report {
            slug: slug.to_string(),
            action,
            reason,
            adopted: None,
        }
    }

    fn json(&self) -> String {
        let mut value = json!({"slug": self.slug, "action": self.action});
        if let Some(reason) = &self.reason {
            value["reason"] = json!(reason);
        }
        if let Some(adopted) = &self.adopted {
            value["adopted"] = json!(adopted);
        }
        value.to_string()
    }

    pub(crate) fn sentence(&self) -> String {
        let what = match self.action {
            "none" => "nothing to do".to_string(),
            "watching" => "on probation, watching".to_string(),
            "kept" => "probation over, the new version stays".to_string(),
            "restored" => {
                "an interrupted swap was undone, the previous version is back".to_string()
            }
            "rolled-back" => {
                "the new version kept failing, so the previous version is back".to_string()
            }
            "busy" => "another ic run is working on it; looked again next time".to_string(),
            "elsewhere" => "the other side of this computer watches it".to_string(),
            other => other.to_string(),
        };
        match &self.reason {
            Some(reason) => format!("{}: {what} ({reason}).", self.slug),
            None => format!("{}: {what}.", self.slug),
        }
    }
}

/// `ic sandbox watch [slug] [--json]` — finish or undo a swap that was interrupted, and judge a probation. Changes
/// nothing when no swap is in flight. With no slug, every sandbox on this machine.
pub fn run(slug: Option<String>, as_json: bool) -> Result<()> {
    docker::require_daemon()?;
    let named = slug.clone();
    let slugs = match slug {
        Some(slug) => vec![slug],
        None => live_slugs().unwrap_or_default(),
    };
    for slug in slugs {
        // Unattended (the machine agent's round has no terminal), the other side's swap is that side's to judge: two
        // watches on one swap each hold only their own side's lock, and could both roll it back (side.rs). A side that
        // has fallen silent leaves its swap to be judged here, said as such.
        let unattended = if crate::tty::have_tty() {
            super::side::Unattended::Ours
        } else {
            super::side::unattended(&slug)
        };
        let report = match unattended {
            super::side::Unattended::Theirs(side) => {
                Report::new(&slug, "elsewhere", Some(super::side::sentence(&side)))
            }
            other => {
                let adopted = match &other {
                    super::side::Unattended::Adopted(adoption) => Some(adoption.sentence()),
                    _ => None,
                };
                let report = match lock::hold(&slug, Wait::Skip)? {
                    None => Report::new(&slug, "busy", None),
                    Some(_held) => watch_one(&slug)?,
                };
                Report { adopted, ..report }
            }
        };
        if as_json {
            // allow(terminal-output): the --json answer, one line per sandbox, read by the machine agent's probation watch.
            println!("{}", report.json());
        } else {
            if let Some(adopted) = &report.adopted {
                crate::ui::note(&format!("{}: {adopted}", report.slug));
            }
            match report.action {
                "rolled-back" | "restored" => crate::ui::warn(&report.sentence()),
                "kept" => crate::ui::done(&report.sentence()),
                _ => crate::ui::quiet(&report.sentence()),
            }
        }
    }
    /* THE EGRESS ROUND (2026-10-27): every sandbox's fence reasserted, its counters read and its status written into it
    (sandbox/egress). After the swaps are judged, so a rollback above is fenced too. Its sentences never reach the
    stdout a `--json` reader parses. */
    if as_json {
        crate::ui::send_human_to_stderr();
    }
    // The sweep over every sandbox is also where a record that outlived its sandbox stops saying it is asleep.
    if named.is_none() {
        crate::sandbox::sleep::forget_gone();
    }
    crate::sandbox::egress::round(named.as_deref());
    Ok(())
}

/// One sandbox. The caller holds its lock.
pub fn watch_one(slug: &str) -> Result<Report> {
    let record = mirror::reconcile(slug);
    let container = container_of(slug);
    let parked = parked_of(slug);
    let live = docker::container_presence(&container);
    let has_parked = docker::container_presence(&parked);
    if let Some(why) = engine_silence(&live, &has_parked) {
        return Ok(unanswered(slug, &why));
    }
    let (live, has_parked) = (live.exists(), has_parked.exists());
    let Some(swap) = record.swap.clone() else {
        // A swap an ic from before the record's swap keys left parked with no replacement.
        if !live && has_parked {
            if let Some(wait) = unless_gone(slug, docker::container_gone(&container)) {
                return Ok(wait);
            }
            let _why = crate::sandbox::intent::Reason::hold(
                "an update was interrupted before the new version started, so the version it left is put back.",
                &[],
            );
            unpark(&container, &parked)?;
            return Ok(Report::new(
                slug,
                "restored",
                Some("an update was interrupted before the new version started".to_string()),
            ));
        }
        return Ok(Report::new(slug, "none", None));
    };
    match swap.phase {
        Phase::Cutover => recover_cutover(slug, &record, &swap, live, has_parked),
        Phase::Probation => judge_probation(slug, &record, &swap, live, has_parked),
    }
}

/* NOTHING IS UNDONE ON AN ENGINE THAT DID NOT ANSWER (2026-11-03). On 2026-10-31 at 23:35 rog's engine stalled, this
watch's `docker inspect` failed, and the failure read as "the new version's container is gone": a healthy 1.380.0 was
rolled back to 1.378.2 and every turn in flight died. Docker's answers are three-valued now (docker.rs `Presence`): a
read the engine did not answer is no look at all (no verdict, no strike, the record untouched) and the next round asks
again; and going back because a container is gone needs it gone twice, a few seconds apart, with `docker ps -a`
agreeing (`docker::container_gone`). */

/// Why docker could not say what the watch needs to know about the two containers, when it could not. Pure.
pub(crate) fn engine_silence(live: &Presence, parked: &Presence) -> Option<String> {
    live.unknown()
        .or_else(|| parked.unknown())
        .map(str::to_string)
}

/// The report of a round the engine did not answer: watching still, with nothing judged or changed.
pub(crate) fn unanswered(slug: &str, why: &str) -> Report {
    Report::new(
        slug,
        "watching",
        Some(format!(
            "docker did not answer ({why}), so nothing was judged or changed; it is looked at again next round"
        )),
    )
}

/// Before anything is undone because the new version's container is gone: None when `gone` (docker::container_gone)
/// confirmed it, else the report to give instead. Pure.
pub(crate) fn unless_gone(slug: &str, gone: Presence) -> Option<Report> {
    match gone {
        Presence::Absent => None,
        Presence::Exists => Some(Report::new(
            slug,
            "watching",
            Some("the new version's container answered again".to_string()),
        )),
        Presence::Unknown(why) => Some(unanswered(slug, &why)),
    }
}

/// A cutover the record says was in flight, found in whatever state it was interrupted in. One that is still alive
/// (its ic run's heartbeat is fresh) is not interrupted, and is left to finish.
fn recover_cutover(
    slug: &str,
    record: &ChannelRecord,
    swap: &Swap,
    live: bool,
    has_parked: bool,
) -> Result<Report> {
    if cutover_in_progress(swap, now_ms()) {
        return Ok(Report::new(
            slug,
            "busy",
            Some("a swap is in progress".to_string()),
        ));
    }
    if swap.live {
        return recover_live_cutover(slug, record, swap, live);
    }
    let container = container_of(slug);
    let told =
        |action: &'static str, why: &str| Ok(Report::new(slug, action, Some(why.to_string())));
    // One that got as far as a probation is on the record as a cutover because `undo` had begun to go back from it.
    let going_back = swap.until.is_some();
    if !live {
        if let Some(wait) = unless_gone(slug, docker::container_gone(&container)) {
            return Ok(wait);
        }
        if !has_parked {
            settle(slug, record, true)?;
            return told("none", "no container is left for this sandbox");
        }
        // Parked, and no replacement was started, or it was removed already: put it back.
        if going_back {
            undo(slug, record, swap, Kind::RolledBack, CUT_OFF_GOING_BACK)?;
            return told("rolled-back", CUT_OFF_GOING_BACK);
        }
        let why = "the update was interrupted before the new version started";
        undo(slug, record, swap, Kind::Restored, why)?;
        return told("restored", why);
    }
    if !has_parked {
        // Stopped before it was set aside, or put back and not started: the old container is here under its own name.
        if docker::inspect(&container, "{{.State.Running}}").as_deref() != Some("true") {
            if let Err(refusal) = docker::capture(&["start", &container]) {
                return told(
                    "watching",
                    &format!("docker did not start the version the update left ({}); it is tried again next round", refusal.0),
                );
            }
        }
        settle(slug, record, true)?;
        if going_back {
            tell_gone_back(slug, swap, Kind::RolledBack, CUT_OFF_GOING_BACK, None);
            return told("rolled-back", CUT_OFF_GOING_BACK);
        }
        return told(
            "restored",
            "the update was interrupted before the swap began",
        );
    }
    // A replacement exists beside the parked one: judged like any new version on probation.
    match docker::container_read(&container, "{{.State.Running}}") {
        Err(why) => Ok(unanswered(slug, &why)),
        // Gone between the two reads: the next round finds out how, rather than this one guessing.
        Ok(None) => told(
            "watching",
            "the new version's container went away while it was looked at",
        ),
        Ok(Some(state)) if state != "true" => {
            undo(
                slug,
                record,
                swap,
                Kind::Restored,
                "the update was interrupted and the new version never started",
            )?;
            told("restored", "the new version never started")
        }
        Ok(Some(_)) => judge_promoted(slug, record, swap, true),
    }
}

/// Said of a new version that failed its probation, when the round that went back from it did not get to its end.
const CUT_OFF_GOING_BACK: &str =
    "the new version kept failing, and going back from it was interrupted";

/// An interrupted cutover whose new version runs is a new version on probation from here on.
fn judge_promoted(
    slug: &str,
    record: &ChannelRecord,
    swap: &Swap,
    has_parked: bool,
) -> Result<Report> {
    let promoted = Swap {
        phase: Phase::Probation,
        until: Some(
            swap.until
                .unwrap_or_else(|| swap.at.saturating_add(probation_ms())),
        ),
        ..swap.clone()
    };
    write_swap(slug, record, promoted.clone())?;
    let record = ChannelRecord {
        swap: Some(promoted.clone()),
        ..record.clone()
    };
    judge_probation(slug, &record, &promoted, true, has_parked)
}

/// A cut-off update that went into the running container (live_apply/update.rs), decided by how far its switch-over got,
/// off the marker it leaves in the container. Not begun: nothing the sandbox uses was touched, and the record goes back to
/// what it was. Begun and not finished: the container holds part of each release, and only a container made from the
/// build it left puts every file right, so it goes back through a rollback onto the pin. Finished: the update is
/// finished (the daemon restarted onto it, when it had not been) and judged as any new version on probation.
fn recover_live_cutover(
    slug: &str,
    record: &ChannelRecord,
    swap: &Swap,
    live: bool,
) -> Result<Report> {
    use crate::sandbox::live_apply::{update, update_decide};
    let container = container_of(slug);
    if !live {
        if let Some(wait) = unless_gone(slug, docker::container_gone(&container)) {
            return Ok(wait);
        }
        settle(slug, record, true)?;
        return Ok(Report::new(
            slug,
            "none",
            Some("no container is left for this sandbox".to_string()),
        ));
    }
    // A marker that could not be read says nothing: taken for none, a container holding part of each release would be
    // recorded as the release it left.
    let marker = match update::read_marker(&container) {
        Err(why) => return Ok(unanswered(slug, &why.0)),
        Ok(marker) => marker,
    };
    match update_decide::marked(marker.as_deref(), swap.at) {
        update_decide::Marked::NotBegun => {
            update::clear_stages(&container);
            settle(slug, record, true)?;
            Ok(Report::new(
                slug,
                "restored",
                Some("the update was interrupted before its files were put in place".to_string()),
            ))
        }
        update_decide::Marked::Switching => {
            let why = "the update was interrupted while its files were being put in place";
            undo(slug, record, swap, Kind::Restored, why)?;
            Ok(Report::new(slug, "restored", Some(why.to_string())))
        }
        update_decide::Marked::Done(marker) => {
            update::finish_cut_off(slug, &container, &marker);
            judge_promoted(slug, record, swap, false)
        }
    }
}

fn judge_probation(
    slug: &str,
    record: &ChannelRecord,
    swap: &Swap,
    live: bool,
    has_parked: bool,
) -> Result<Report> {
    let container = container_of(slug);
    if !live {
        if let Some(wait) = unless_gone(slug, docker::container_gone(&container)) {
            return Ok(wait);
        }
        if has_parked {
            undo(
                slug,
                record,
                swap,
                Kind::RolledBack,
                "the new version's container is gone",
            )?;
            return Ok(Report::new(
                slug,
                "rolled-back",
                Some("the new version's container is gone".to_string()),
            ));
        }
        settle(slug, record, false)?;
        return Ok(Report::new(
            slug,
            "none",
            Some("no container is left for this sandbox".to_string()),
        ));
    }
    let now = now_ms();
    let mut seen = match look(&container, swap.at) {
        Ok(seen) => seen,
        Err(why) => return Ok(unanswered(slug, &why)),
    };
    seen.held = stopped_on_purpose(record);
    let (daemon_start, container_start_ticks, daemon_restarts) = restarts_seen(
        swap,
        seen.daemon_started,
        seen.container_start_ticks,
        ic_started_at(&ledger::read(&container)),
    );
    seen.daemon_restarts = daemon_restarts;
    let tracked = Swap {
        daemon_start,
        container_start_ticks,
        daemon_restarts,
        ..swap.clone()
    };
    let verdict = judge(&seen, &tracked, now, grace_ms());
    let over = tracked.until.is_some_and(|until| now >= until);
    match step(verdict, tracked.strikes, over) {
        Step::RollBack(reason) => {
            undo(slug, record, &tracked, Kind::RolledBack, &reason)?;
            Ok(Report::new(slug, "rolled-back", Some(reason)))
        }
        Step::Keep => {
            keep(slug, record, &tracked)?;
            Ok(Report::new(slug, "kept", None))
        }
        Step::Watch { strikes, reason } => {
            // Written only when something moved: a strike always does, a healthy look when strikes were standing, a
            // pending one when the restart count it noticed changed.
            let settled = Swap { strikes, ..tracked };
            if settled != *swap {
                write_swap(slug, record, settled)?;
            }
            Ok(Report::new(slug, "watching", reason))
        }
    }
}

fn write_swap(slug: &str, record: &ChannelRecord, swap: Swap) -> Result<()> {
    record::write(
        slug,
        &ChannelRecord {
            swap: Some(swap),
            ..record.clone()
        },
    )?;
    mirror::push(slug);
    Ok(())
}

/// Put a parked container back under its name and start it. The replacement, if any, is removed first, and the turns
/// it was running are picked up by the version put back (resume.rs). The sandbox is told why first, through whichever
/// of the two still exists (they share its volume). Fails when the parked container could not take its name back or was
/// not started: what is left of the way back is still there, and the next round takes it up.
fn unpark(container: &str, parked: &str) -> Result<()> {
    let holder = if docker::container_exists(container) {
        container
    } else {
        parked
    };
    crate::sandbox::intent::leave(
        holder,
        crate::sandbox::intent::Action::Swap,
        "the probation watch put back the version an update left.",
    );
    crate::sandbox::resume::ask(holder);
    docker::quiet(&["rm", "-f", container]);
    if let Err(refusal) = docker::capture(&["rename", parked, container]) {
        crate::util::bail!("the previous version is kept as {parked} but could not take its name back ({}); the next round tries again.", refusal.0);
    }
    if let Err(refusal) = docker::capture(&["start", container]) {
        crate::util::bail!("the previous version is back as {container} and docker did not start it ({}); the next round tries again.", refusal.0);
    }
    Ok(())
}

/// Go back to the version the swap left: the parked container when it is still here (seconds, nothing downloaded or
/// built), else a rollback to the pinned image. The record becomes what it was before the swap, remembering which
/// version was given up on, and the sandbox is told why. The container put back is waited for as a swap's new one is
/// (a rollback's own flow waits for its own), so what the owner is told is where the sandbox stands, not where it was
/// meant to be.
fn undo(slug: &str, record: &ChannelRecord, swap: &Swap, kind: Kind, reason: &str) -> Result<()> {
    let container = container_of(slug);
    let parked = parked_of(slug);
    // Which way back is decided on docker's answer, never on its silence: an unanswered read is not a parked container
    // gone, and the pinned-image rollback it would start replaces the sandbox. A swap that went into the running
    // container parked nothing: a parked container then is an older swap's, never the version this one left.
    let parked_here = !swap.live
        && match docker::container_presence(&parked) {
            Presence::Unknown(why) => crate::util::bail!(
                "{slug}: nothing was undone, docker did not answer about {parked} ({why}); the next round looks again."
            ),
            presence => presence.exists(),
        };
    let log = Log::create_named("recreate", "recreate-watch")?;
    log.section(&format!(
        "going back from {} ({reason})",
        swap.to.as_deref().unwrap_or("the new version")
    ));
    if docker::container_exists(&container) {
        log.section(&format!("container logs ({container})"));
        docker::logs_into(&container, "500", &log);
    }
    let before = record::read_before(slug).ok().flatten();
    let mut down = None;
    let _why = crate::sandbox::intent::Reason::hold(
        format!(
            "the probation watch went back from {} to {}: {reason}",
            swap.to.as_deref().unwrap_or("the new version"),
            swap.from
                .as_deref()
                .unwrap_or("the version the update left")
        ),
        &[],
    );
    if parked_here {
        let restored = ChannelRecord {
            swap: None,
            rolled_back_from: swap.to.clone().or_else(|| record.rolled_back_from.clone()),
            ..before.unwrap_or_else(|| record.clone())
        };
        // NOTED BEFORE IT IS DONE: a swap being undone is an interrupted cutover to whoever finds it, with the record to
        // end on beside it. Left on probation, a round that died after the rename would have the old version judged as
        // the new one, and one that died before the start would leave the sandbox stopped. A note that cannot be written
        // keeps nobody from going back.
        if record::write_before(slug, &restored).is_ok() {
            let undoing = ChannelRecord {
                swap: Some(Swap {
                    phase: Phase::Cutover,
                    ..swap.clone()
                }),
                ..record.clone()
            };
            let _ = record::write(slug, &undoing);
        }
        unpark(&container, &parked)?;
        record::write(slug, &restored)?;
        record::remove_before(slug);
        if let Err(silent) = crate::health::first_answer(&container) {
            log.section(&format!("restored container logs ({container})"));
            docker::logs_into(&container, "500", &log);
            down = Some(silent.describe());
        }
    } else {
        // No parked container: the pin the swap recorded is the way back, through the ordinary rollback flow.
        settle(slug, record, false)?;
        recreate::run(
            Mode::Rollback { to: None },
            Some(slug.to_string()),
            Preflight::Run,
        )?;
        let after = record::read(slug)?;
        record::write(
            slug,
            &ChannelRecord {
                rolled_back_from: swap.to.clone(),
                ..after
            },
        )?;
    }
    mirror::push(slug);
    let said = went_back_because(reason, down.as_deref());
    tell_gone_back(slug, swap, kind, &said, Some(&log.path));
    crate::ui::warn(&format!(
        "{slug}: went back from {} — {said}. Log: {}",
        swap.to.as_deref().unwrap_or("the new version"),
        log.path.display()
    ));
    Ok(())
}

/// Tells the sandbox which version it is back on, and why.
fn tell_gone_back(slug: &str, swap: &Swap, kind: Kind, reason: &str, log: Option<&Path>) {
    outcome::write(
        &container_of(slug),
        &Outcome {
            result: kind,
            verb: "watch",
            from: swap.from.as_deref(),
            to: swap.to.as_deref(),
            reason: Some(reason),
            log,
            keep_until: None,
        },
    );
}

/// Why the watch went back, and, when the version put back does not come up either, that too. Pure.
fn went_back_because(reason: &str, down: Option<&str>) -> String {
    match down {
        None => reason.to_string(),
        Some(why) => format!(
            "{reason}; the version put back does not come up either: {why} (`ic sandbox doctor` checks every layer between here and it)"
        ),
    }
}

/// The probation is over and the new version stays: let the parked container go, drop the pins nothing names any
/// more, and tell the sandbox.
fn keep(slug: &str, record: &ChannelRecord, swap: &Swap) -> Result<()> {
    docker::quiet(&["rm", "-f", &parked_of(slug)]);
    let before = record::read_before(slug).ok().flatten();
    record::write(
        slug,
        &ChannelRecord {
            swap: None,
            ..record.clone()
        },
    )?;
    record::remove_before(slug);
    if let Some(before) = before {
        drop_unnamed_pins(slug, &before, record);
    }
    mirror::push(slug);
    outcome::write(
        &container_of(slug),
        &Outcome {
            result: Kind::Kept,
            verb: &swap.verb,
            from: swap.from.as_deref(),
            to: swap.to.as_deref(),
            reason: None,
            log: None,
            keep_until: None,
        },
    );
    Ok(())
}

/// Pins the record before the swap named that the record now does not: what the swap pushed off the end of the list.
/// Kept through the probation so going back finds every one of them; only this sandbox's own pins are ever removed.
pub fn drop_unnamed_pins(slug: &str, before: &ChannelRecord, now: &ChannelRecord) {
    for image in unnamed_pins(slug, before, now) {
        docker::quiet(&["rmi", &image]);
    }
}

/// Those pins, the environment build pinned beside a base counted with it. Pure.
fn unnamed_pins(slug: &str, before: &ChannelRecord, now: &ChannelRecord) -> Vec<String> {
    let named: Vec<String> = now.targets().iter().flat_map(Pin::images).collect();
    before
        .targets()
        .iter()
        .flat_map(Pin::images)
        .filter(|image| {
            image.starts_with(&format!("intentic-sandbox-rollback-{slug}:"))
                && !named.contains(image)
        })
        .collect()
}

/// A swap that is over without being judged (a new swap superseding it, an interrupted one undone by hand): the record
/// loses its swap keys, and an interrupted CUTOVER's record goes back to what it was before it, since the swap it
/// described did not happen.
pub fn settle(slug: &str, record: &ChannelRecord, interrupted: bool) -> Result<ChannelRecord> {
    let before = record::read_before(slug).ok().flatten();
    let settled = match (interrupted, before) {
        (true, Some(before)) => ChannelRecord {
            swap: None,
            ..before
        },
        _ => ChannelRecord {
            swap: None,
            ..record.clone()
        },
    };
    record::write(slug, &settled)?;
    record::remove_before(slug);
    mirror::push(slug);
    Ok(settled)
}

#[cfg(test)]
mod flow_tests;
#[cfg(test)]
mod tests {
    use super::*;

    const MIN: u64 = 60_000;

    #[test]
    fn a_pin_that_falls_off_the_list_takes_its_environment_build_with_it_and_a_kept_one_keeps_it() {
        let pin = |id: &str| Pin {
            image: format!("intentic-sandbox-rollback-x:{id}"),
            env_image: Some(format!("intentic-sandbox-rollback-x:env-{id}")),
            env_hash: Some("h".to_string()),
            ..Pin::default()
        };
        let before = ChannelRecord {
            kept: vec![pin("222222222222")],
            ..ChannelRecord::default()
        }
        .with_previous(Some(&pin("111111111111")));
        let now = ChannelRecord::default().with_previous(Some(&pin("111111111111")));
        assert_eq!(
            unnamed_pins("x", &before, &now),
            vec![
                "intentic-sandbox-rollback-x:222222222222".to_string(),
                "intentic-sandbox-rollback-x:env-222222222222".to_string(),
            ]
        );
        assert!(unnamed_pins("x", &before, &before).is_empty());
    }

    fn swap(at: u64, reach: Option<&str>) -> Swap {
        Swap {
            phase: Phase::Probation,
            at,
            verb: "update".to_string(),
            from: Some("1.315.0".to_string()),
            to: Some("1.316.0".to_string()),
            until: Some(at + 24 * 60 * MIN),
            reach: reach.map(str::to_string),
            strikes: 0,
            daemon_start: None,
            container_start_ticks: None,
            daemon_restarts: 0,
            alive: None,
            live: false,
        }
    }

    fn healthy() -> Look {
        Look {
            running: true,
            answered: true,
            ready: Some(true),
            journal: Some("none".to_string()),
            reach: Some("reachable".to_string()),
            ..Look::default()
        }
    }

    #[test]
    fn a_healthy_new_version_is_healthy_at_any_time() {
        assert_eq!(
            judge(&healthy(), &swap(0, Some("reachable")), 1, 10 * MIN),
            Verdict::Healthy
        );
        assert_eq!(
            judge(&healthy(), &swap(0, Some("reachable")), 600 * MIN, 10 * MIN),
            Verdict::Healthy
        );
    }

    #[test]
    fn slowness_inside_the_grace_is_waited_out_and_held_against_it_after() {
        let starting = Look {
            ready: Some(false),
            ..healthy()
        };
        assert_eq!(
            judge(&starting, &swap(0, None), 5 * MIN, 10 * MIN),
            Verdict::Pending
        );
        assert!(matches!(
            judge(&starting, &swap(0, None), 11 * MIN, 10 * MIN),
            Verdict::Strike(_)
        ));
        let silent = Look {
            answered: false,
            ..healthy()
        };
        assert_eq!(
            judge(&silent, &swap(0, None), 5 * MIN, 10 * MIN),
            Verdict::Pending
        );
        assert!(matches!(
            judge(&silent, &swap(0, None), 11 * MIN, 10 * MIN),
            Verdict::Strike(_)
        ));
    }

    #[test]
    fn a_crash_loop_a_failed_conversion_or_a_failed_boot_goes_back_at_once() {
        let looping = Look {
            running: false,
            restarts: 3,
            ..Look::default()
        };
        assert!(matches!(
            judge(&looping, &swap(0, None), MIN, 10 * MIN),
            Verdict::Fail(_)
        ));
        let failed = Look {
            journal: Some("failed".to_string()),
            ..healthy()
        };
        assert!(matches!(
            judge(&failed, &swap(0, None), MIN, 10 * MIN),
            Verdict::Fail(_)
        ));
        let boot = Look {
            boot_failure: Some("SQLITE_CORRUPT".to_string()),
            ..Look::default()
        };
        match judge(&boot, &swap(0, None), MIN, 10 * MIN) {
            Verdict::Fail(reason) => assert!(reason.contains("SQLITE_CORRUPT"), "{reason}"),
            other => panic!("expected a failure, got {other:?}"),
        }
        // A container that stopped once is a strike, not yet a loop.
        let stopped = Look {
            running: false,
            restarts: 1,
            ..Look::default()
        };
        assert!(matches!(
            judge(&stopped, &swap(0, None), MIN, 10 * MIN),
            Verdict::Strike(_)
        ));
    }

    #[test]
    fn a_tunnel_is_only_required_of_a_version_whose_predecessor_had_one() {
        let lost = Look {
            reach: Some("unreachable".to_string()),
            ..healthy()
        };
        assert!(matches!(
            judge(&lost, &swap(0, Some("reachable")), 11 * MIN, 10 * MIN),
            Verdict::Strike(_)
        ));
        assert_eq!(
            judge(&lost, &swap(0, Some("reachable")), 5 * MIN, 10 * MIN),
            Verdict::Pending
        );
        // The old version had no tunnel to lose (a loopback-only sandbox, or one whose edge was already down).
        assert_eq!(
            judge(&lost, &swap(0, Some("unreachable")), 11 * MIN, 10 * MIN),
            Verdict::Healthy
        );
        assert_eq!(
            judge(&lost, &swap(0, None), 11 * MIN, 10 * MIN),
            Verdict::Healthy
        );
        // A daemon too old to probe itself is not held to a probe.
        let unprobed = Look {
            reach: None,
            ..healthy()
        };
        assert_eq!(
            judge(&unprobed, &swap(0, Some("reachable")), 11 * MIN, 10 * MIN),
            Verdict::Healthy
        );
    }

    #[test]
    fn a_long_open_journal_is_a_boot_that_will_not_finish() {
        let converting = Look {
            journal: Some("open".to_string()),
            ..healthy()
        };
        assert_eq!(
            judge(&converting, &swap(0, None), 14 * MIN, 10 * MIN),
            Verdict::Pending
        );
        assert!(matches!(
            judge(&converting, &swap(0, None), 16 * MIN, 10 * MIN),
            Verdict::Strike(_)
        ));
    }

    #[test]
    fn a_daemon_that_keeps_starting_again_inside_a_running_container_is_a_crash_loop() {
        let at = 1_000;
        let first = swap(at, None);
        // The first start the watch sees is the baseline, not a restart.
        assert_eq!(
            restarts_seen(&first, Some(at + 10), None, None),
            (Some(at + 10), None, 0)
        );
        let known = Swap {
            daemon_start: Some(at + 10),
            ..first.clone()
        };
        assert_eq!(
            restarts_seen(&known, Some(at + 10), None, None),
            (Some(at + 10), None, 0)
        );
        assert_eq!(
            restarts_seen(&known, Some(at + 50), None, None),
            (Some(at + 50), None, 1)
        );
        // A marker that cannot be read changes nothing.
        assert_eq!(
            restarts_seen(&known, None, None, None),
            (Some(at + 10), None, 0)
        );
        let looping = Look {
            daemon_restarts: 3,
            ..healthy()
        };
        assert!(
            matches!(judge(&looping, &first, 2 * MIN, 10 * MIN), Verdict::Fail(reason) if reason.contains("3 restarts"))
        );
    }

    #[test]
    fn a_container_restart_does_not_count_as_a_daemon_crash() {
        let at = 1_000;
        let mut tracked = Swap {
            daemon_start: Some(at + 10),
            container_start_ticks: Some(100),
            ..swap(at, None)
        };
        // These are three daemon starts, each in a new container after the host restarted. Probation sees a changed
        // marker each time, but the PID 1 start ticks show that none was a daemon-only restart.
        for (started, container_start_ticks) in [(at + 50, 200), (at + 60, 300), (at + 70, 400)] {
            let (daemon_start, container_start_ticks, daemon_restarts) =
                restarts_seen(&tracked, Some(started), Some(container_start_ticks), None);
            tracked = Swap {
                daemon_start,
                container_start_ticks,
                daemon_restarts,
                ..tracked
            };
            assert_eq!(tracked.daemon_restarts, 0);
        }

        // Once the new container is the baseline, a later daemon-only restart still counts.
        assert_eq!(
            restarts_seen(&tracked, Some(at + 90), Some(400), None),
            (Some(at + 90), Some(400), 1)
        );
    }

    #[test]
    fn a_start_from_a_stop_is_no_crash_before_or_after_the_ledger_has_it() {
        let at = 1_000;
        let slept = Swap {
            daemon_start: Some(at + 10),
            container_start_ticks: Some(100),
            ..swap(at, None)
        };
        // Asked for at 40, up at 50, and the ledger (None, or ic's start before this one) not written yet.
        for ledger in [None, Some(at + 5)] {
            assert_eq!(
                restarts_seen(&slept, Some(at + 50), Some(200), ledger),
                (Some(at + 50), Some(200), 0)
            );
        }
        let woken = Swap {
            daemon_start: Some(at + 50),
            container_start_ticks: Some(200),
            ..slept
        };
        // The entry that arrives after the look adds nothing, and does not excuse the daemon's own restart later on.
        assert_eq!(
            restarts_seen(&woken, Some(at + 50), Some(200), Some(at + 40)),
            (Some(at + 50), Some(200), 0)
        );
        assert_eq!(
            restarts_seen(&woken, Some(at + 90), Some(200), Some(at + 40)),
            (Some(at + 90), Some(200), 1)
        );
    }

    #[test]
    fn going_back_says_when_the_version_put_back_does_not_come_up_either() {
        assert_eq!(
            went_back_because("the new version kept crashing (3 restarts)", None),
            "the new version kept crashing (3 restarts)"
        );
        assert_eq!(
            went_back_because(
                "the new version kept crashing (3 restarts)",
                Some("it did not answer within 480s")
            ),
            "the new version kept crashing (3 restarts); the version put back does not come up either: it did not answer within 480s (`ic sandbox doctor` checks every layer between here and it)"
        );
    }

    #[test]
    fn a_daemon_netd_keeps_restarting_goes_back_at_once_inside_the_grace() {
        // A daemon that cannot load a module dies before it writes its boot marker, so the probation's own count stays
        // at nought while netd restarts it every few seconds (2026-10-06): netd's word is enough.
        let looping = Look {
            running: true,
            answered: false,
            crash_loop: crate::health::crash_loop(&crate::health::NodeVitals {
                node: "restarting".to_string(),
                restarts: 3,
            }),
            ..Look::default()
        };
        assert_eq!(
            judge(&looping, &swap(0, None), MIN, 10 * MIN),
            Verdict::Fail(
                "the new version's daemon kept crashing: netd restarted it 3 times in the last ten minutes, and it is down again"
                    .to_string()
            )
        );
    }

    #[test]
    fn a_sandbox_stopped_on_purpose_during_its_probation_is_waited_for_not_rolled_back() {
        // `ic sandbox stop` hours into a probation (2026-10 bug hunt): the watch struck the stopped container every
        // minute, then went back to the parked version and started it, undoing both the update and the stop.
        let stopped = Look {
            running: false,
            held: true,
            ..Look::default()
        };
        assert_eq!(
            judge(
                &stopped,
                &swap(0, Some("reachable")),
                5 * 60 * MIN,
                10 * MIN
            ),
            Verdict::Pending
        );
        // Not even a boot failure from before the stop sends it back while it stands stopped on purpose.
        let failed_then_stopped = Look {
            boot_failure: Some("boom".to_string()),
            ..stopped.clone()
        };
        assert_eq!(
            judge(&failed_then_stopped, &swap(0, None), 5 * 60 * MIN, 10 * MIN),
            Verdict::Pending
        );
        // A container nobody stopped that is not running is still held against it.
        let down = Look {
            held: false,
            ..stopped
        };
        assert!(matches!(
            judge(&down, &swap(0, None), 5 * 60 * MIN, 10 * MIN),
            Verdict::Strike(_)
        ));
    }

    #[test]
    fn a_sandbox_asleep_is_stopped_on_purpose_and_a_probation_that_runs_out_meanwhile_keeps_it() {
        let asleep = ChannelRecord {
            asleep: true,
            ..ChannelRecord::default()
        };
        let held = ChannelRecord {
            held: true,
            ..ChannelRecord::default()
        };
        assert!(stopped_on_purpose(&asleep));
        assert!(stopped_on_purpose(&held));
        assert!(!stopped_on_purpose(&ChannelRecord::default()));
        let sleeping = Look {
            running: false,
            held: stopped_on_purpose(&asleep),
            ..Look::default()
        };
        assert_eq!(
            judge(
                &sleeping,
                &swap(0, Some("reachable")),
                3 * 60 * MIN,
                10 * MIN
            ),
            Verdict::Pending
        );
        assert_eq!(step(Verdict::Pending, 0, true), Step::Keep);
    }

    #[test]
    fn a_probation_is_settled_once_no_look_can_still_be_pending_and_no_strike_stands() {
        let grace = 10 * MIN;
        let at = 1_000;
        // The latest a look can still wait on the new version: a tunnel still checking, five minutes past the grace.
        assert!(!settled_with(&swap(at, None), at + 15 * MIN - 1, grace));
        assert!(settled_with(&swap(at, None), at + 15 * MIN, grace));
        assert!(settled_with(&swap(at, None), at + 20 * 60 * MIN, grace));
        // A shorter grace (the nightly drill's) still waits out a conversion's limit.
        assert!(!settled_with(&swap(at, None), at + 14 * MIN, 0));
        let struck = Swap {
            strikes: 1,
            ..swap(at, None)
        };
        assert!(!settled_with(&struck, at + 60 * MIN, grace));
        let cutover = Swap {
            phase: Phase::Cutover,
            ..swap(at, None)
        };
        assert!(!settled_with(&cutover, at + 60 * MIN, grace));
    }

    #[test]
    fn a_start_or_restart_made_through_ic_is_not_a_crash() {
        // Three restarts by a person or the keeper (each noted in the ledger before it is made) across a probation
        // used to read as a daemon crash loop and roll a healthy version back (2026-10 bug hunt).
        let at = 1_000;
        let mut tracked = Swap {
            daemon_start: Some(at + 10),
            ..swap(at, None)
        };
        for (restart, started) in [
            (at + 100, at + 105),
            (at + 200, at + 203),
            (at + 300, at + 310),
        ] {
            let (start, container_start_ticks, restarts) =
                restarts_seen(&tracked, Some(started), None, Some(restart));
            tracked = Swap {
                daemon_start: start,
                container_start_ticks,
                daemon_restarts: restarts,
                ..tracked
            };
        }
        assert_eq!(tracked.daemon_restarts, 0);
        // A start after the last one ic made is the daemon's own, and counts.
        assert_eq!(
            restarts_seen(&tracked, Some(at + 400), None, Some(at + 300)),
            (Some(at + 400), None, 1)
        );
        // So does one with no ic restart at all.
        assert_eq!(
            restarts_seen(&tracked, Some(at + 400), None, None),
            (Some(at + 400), None, 1)
        );
    }

    #[test]
    fn the_latest_start_or_restart_made_through_ic_is_read_off_the_ledger() {
        let ledger = Ledger::default()
            .noted(ledger::RESTART, 5_000, true)
            .noted(ledger::START, 7_000, false)
            .noted("rollback", 9_000, false);
        assert_eq!(ic_started_at(&ledger), Some(7_000));
        assert_eq!(ic_started_at(&Ledger::default()), None);
    }

    #[test]
    fn a_cutover_with_a_fresh_heartbeat_is_in_progress_and_one_gone_quiet_is_interrupted() {
        let cutover = Swap {
            phase: Phase::Cutover,
            ..swap(1_000, None)
        };
        assert!(cutover_in_progress(&cutover, 1_000 + 30_000));
        assert!(!cutover_in_progress(&cutover, 1_000 + 120_000));
        let beating = Swap {
            alive: Some(200_000),
            ..cutover.clone()
        };
        assert!(cutover_in_progress(&beating, 250_000));
        assert!(!cutover_in_progress(&beating, 400_000));
        // A probation is never a cutover in progress, however recent.
        assert!(!cutover_in_progress(&swap(1_000, None), 1_001));
    }

    /* THE POLICY AND THE RULE ARE THE CONTRACT'S TOO: golden/update-probation.json, which the platform's hosted watch
    applies through `judgeProbation` (the contract's state/update-probation.ts, tested against the same file). */
    const POLICY: &str =
        include_str!("../../../../_shared/sandbox-contract/golden/update-probation.json");

    fn policy() -> Value {
        serde_json::from_str(POLICY).expect("JSON")
    }

    fn string_of(value: &Value) -> Option<String> {
        value.as_str().map(str::to_string)
    }

    /// A look from the golden's `base` with a case's `look` laid over it.
    fn look_of(policy: &Value, over: &Value) -> Look {
        let mut merged = policy["base"].as_object().expect("base").clone();
        for (key, value) in over.as_object().expect("look") {
            merged.insert(key.clone(), value.clone());
        }
        let field = |name: &str| merged.get(name).cloned().unwrap_or(Value::Null);
        Look {
            running: field("running").as_bool().expect("running"),
            restarting: field("restarting").as_bool().expect("restarting"),
            restarts: field("restarts").as_u64().expect("restarts"),
            answered: field("answered").as_bool().expect("answered"),
            ready: field("ready").as_bool(),
            journal: string_of(&field("journal")),
            reach: string_of(&field("reach")),
            boot_failure: string_of(&field("bootFailure")),
            daemon_started: None,
            container_start_ticks: field("containerStartTicks").as_u64(),
            daemon_restarts: field("daemonRestarts").as_u64().expect("daemonRestarts") as u32,
            crash_loop: string_of(&field("crashLoop")),
            held: field("held").as_bool().expect("held"),
        }
    }

    fn verdict_of(value: &Value) -> Verdict {
        let reason = || string_of(&value["reason"]).expect("reason");
        match value["kind"].as_str().expect("kind") {
            "healthy" => Verdict::Healthy,
            "pending" => Verdict::Pending,
            "strike" => Verdict::Strike(reason()),
            "fail" => Verdict::Fail(reason()),
            other => panic!("a verdict the golden should not name: {other}"),
        }
    }

    #[test]
    fn the_contracts_policy_numbers_are_the_ones_ic_runs_by() {
        let policy = policy();
        let numbers = &policy["policy"];
        assert_eq!(numbers["watchMs"].as_u64(), Some(PROBATION_SECS * 1000));
        assert_eq!(numbers["graceMs"].as_u64(), Some(GRACE_SECS * 1000));
        assert_eq!(numbers["journalMs"].as_u64(), Some(JOURNAL_SECS * 1000));
        assert_eq!(numbers["strikes"].as_u64(), Some(STRIKES as u64));
        assert_eq!(
            numbers["keptBuilds"].as_u64(),
            Some(record::MAX_KEPT as u64)
        );
        assert_eq!(
            numbers["crashLoopRestarts"].as_u64(),
            Some(CRASH_LOOP_RESTARTS as u64)
        );
        assert_eq!(RESTARTS, CRASH_LOOP_RESTARTS as u64);
        assert_eq!(DAEMON_RESTARTS, CRASH_LOOP_RESTARTS);
    }

    #[test]
    fn every_look_in_the_contracts_cases_is_judged_as_the_golden_says() {
        let policy = policy();
        let cases = policy["judge"].as_array().expect("judge cases");
        assert!(cases.len() >= 25, "the file holds the cases it should");
        for case in cases {
            let look = look_of(&policy, &case["look"]);
            let swap = Swap {
                reach: string_of(&case["swap"]["reach"]),
                ..swap(case["swap"]["at"].as_u64().expect("at"), None)
            };
            let grace = case["graceMs"]
                .as_u64()
                .unwrap_or(policy["policy"]["graceMs"].as_u64().expect("graceMs"));
            assert_eq!(
                judge(&look, &swap, case["now"].as_u64().expect("now"), grace),
                verdict_of(&case["verdict"]),
                "{}",
                case["name"]
            );
        }
    }

    #[test]
    fn every_step_in_the_contracts_cases_is_decided_as_the_golden_says() {
        let policy = policy();
        let cases = policy["steps"].as_array().expect("step cases");
        assert!(cases.len() >= 10, "the file holds the cases it should");
        for case in cases {
            let expected = &case["step"];
            let reason = string_of(&expected["reason"]);
            let want = match expected["action"].as_str().expect("action") {
                "roll-back" => Step::RollBack(reason.expect("reason")),
                "watch" => Step::Watch {
                    strikes: expected["strikes"].as_u64().expect("strikes") as u32,
                    reason,
                },
                "keep" => Step::Keep,
                other => panic!("a step the golden should not name: {other}"),
            };
            assert_eq!(
                step(
                    verdict_of(&case["verdict"]),
                    case["strikes"].as_u64().expect("strikes") as u32,
                    case["over"].as_bool().expect("over")
                ),
                want,
                "{}",
                case["name"]
            );
        }
    }

    #[test]
    fn what_watch_says_is_one_json_line_the_agent_reads() {
        let report = Report::new(
            "abc",
            "rolled-back",
            Some("the new version kept crashing (3 restarts)".to_string()),
        );
        let parsed: Value = serde_json::from_str(&report.json()).expect("JSON");
        assert_eq!(
            parsed,
            json!({"slug": "abc", "action": "rolled-back", "reason": "the new version kept crashing (3 restarts)"})
        );
        assert_eq!(
            Report::new("abc", "none", None).json(),
            r#"{"action":"none","slug":"abc"}"#
        );
    }

    #[test]
    fn a_round_the_engine_did_not_answer_judges_nothing_and_undoes_nothing() {
        let stuck = Presence::Unknown("docker did not answer within 20 seconds".to_string());
        assert_eq!(
            engine_silence(&stuck, &Presence::Exists),
            Some("docker did not answer within 20 seconds".to_string())
        );
        assert_eq!(
            engine_silence(&Presence::Absent, &stuck),
            Some("docker did not answer within 20 seconds".to_string())
        );
        assert_eq!(engine_silence(&Presence::Absent, &Presence::Exists), None);
        assert_eq!(engine_silence(&Presence::Exists, &Presence::Absent), None);
        let report = unanswered("abc", "docker did not answer within 20 seconds");
        assert_eq!(
            report,
            Report::new(
                "abc",
                "watching",
                Some("docker did not answer (docker did not answer within 20 seconds), so nothing was judged or changed; it is looked at again next round".to_string())
            )
        );
    }

    #[test]
    fn going_back_because_the_container_is_gone_waits_for_the_absence_to_be_confirmed() {
        assert_eq!(unless_gone("abc", Presence::Absent), None);
        assert_eq!(
            unless_gone("abc", Presence::Exists),
            Some(Report::new(
                "abc",
                "watching",
                Some("the new version's container answered again".to_string())
            ))
        );
        assert_eq!(
            unless_gone(
                "abc",
                Presence::Unknown("docker ps -a did not answer".to_string())
            ),
            Some(unanswered("abc", "docker ps -a did not answer"))
        );
    }
}
