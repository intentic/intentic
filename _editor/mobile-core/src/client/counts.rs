//! The bottom bar's counts for the open sandbox (redesign area 2), as the web's rail tiles count them
//! (`shell/rail/sectionTiles.ts`): Agents, what needs the reader (the board's Attention cards and the automation wakes
//! held for a yes); Workspace, the files changed and not committed (`recordableTotal`); Messages, unread threads,
//! contact requests and contacts' tasks waiting for an Allow; Run, whether something it started runs; More, what the
//! "Needs you" list holds beside those, which the daemon judges (`GET /system/needs-you`) for the phone and the web alike.
//!
//! Nothing here polls the daemon but the Apps tile's computers, every 30 s as the web does, and only while the app is
//! in sight: each count is read once the link says hello, and again when the `/events` stream says what it stands on
//! moved (a workspace path, a ref, a runtime domain). Reads asked for within half a second go as one round. What was
//! read is kept per sandbox, so a cold start says the last counts with the board.

use super::daemon::{Reads, Way};
use super::{Client, State, conversations};
use crate::bridge::{
    AlertRow, AlertStands, BarCounts, BoardCard, BoardLane, Event, NeedsKind, NeedsRow, Outcome,
    WhenAway,
};
use crate::net::HttpError;
use crate::session::SessionError;
use crate::wire::agents::{AGENTS, AgentsList};
use crate::wire::alerts::{ALERTS, AlertState, Alerts};
use crate::wire::counts::{
    AUDIENCE, AudienceRead, BackupTroubleKind, CiDiskKind, DeviceRuns, HOSTS, Hosts, NEEDS_YOU,
    NeedsYou, NeedsYouRow, NeedsYouWhat, PANELS, Panels, RUN_TARGETS, RUNS_ACTIVE, Removing,
    RunTargets, S2sTasks, S2sThreads, SETTINGS, SETTINGS_PATCH, SettingsRead, TASKS, THREADS,
    runs_query,
};
use crate::wire::events::Hello;
use crate::wire::git::{CHANGES as GIT_CHANGES, GitChanges};
use crate::wire::session::MemberTier;
use futures_util::future::{BoxFuture, join_all};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::time::Duration;

/// What a round of reads refreshes, one bit per read.
pub(super) mod reads {
    pub const CHANGES: u32 = 1 << 0;
    pub const MESSAGES: u32 = 1 << 1;
    pub const PANELS: u32 = 1 << 2;
    pub const DEVICES: u32 = 1 << 3;
    /// What the sandbox needs from the reader, as the daemon judged it.
    pub const NEEDS: u32 = 1 << 4;
    /// The settings: what agents do while the owner is away (redesign area 3b).
    pub const SETTINGS: u32 = 1 << 5;
    pub const HOSTS: u32 = 1 << 6;
    pub const HELD: u32 = 1 << 7;
    /// How the sandbox runs, which picks the words for everyone on it.
    pub const AUDIENCE: u32 = 1 << 8;
    /// What agents raised for a person to answer in time.
    pub const ALERTS: u32 = 1 << 9;
    pub const ALL: u32 = (1 << 10) - 1;
}

/// How long a round waits for the frames after the one that asked for it, so a burst of them is one read.
const SETTLE: Duration = Duration::from_millis(500);
/// How often the Apps tile's computers are asked what runs (the web's `RUNS_RAIL_POLL_MS`).
pub(super) const DEVICES_EVERY: Duration = Duration::from_secs(30);

fn counts_key(sandbox: &str) -> String {
    format!("counts:{sandbox}")
}

/// The counts' parts as last read, kept per sandbox.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
struct Kept {
    attention: u32,
    held: u32,
    workspace: Option<u32>,
    messages: Option<u32>,
    /// The Apps tile is shown: a reader who may run things, and a repository with apps (`GET /panels` lists one).
    run_shown: bool,
    panels_running: bool,
    devices_running: bool,
    /// More's "Needs you" rows. Defaulted, and under a name of its own: counts kept by a core from before hold rules'
    /// answers under `needs`.
    #[serde(default)]
    rows: Vec<NeedsRow>,
    // Redesign area 3b (shell): More's Devices row and the board's moon.
    #[serde(default)]
    live: Option<u32>,
    #[serde(default)]
    when_away: Option<WhenAway>,
    /// The sandbox runs hands-off; absent until it said how it runs.
    #[serde(default)]
    hands_off: Option<bool>,
    /// How many files each conversation landed that no commit holds yet.
    #[serde(default)]
    uncommitted: BTreeMap<String, u32>,
}

impl Kept {
    /// The sandbox speaks the web's plain words.
    fn plain(&self) -> bool {
        self.hands_off == Some(true)
    }
}

/// The open sandbox's counts and the reads that keep them.
#[derive(Default)]
pub(super) struct Tally {
    sandbox: Option<String>,
    /// Moves with each sandbox the counts are made for: a round begun for another one, or for this one before it was
    /// left and opened again, puts nothing here.
    turn: u64,
    tier: Option<MemberTier>,
    kept: Kept,
    /// The alerts as last read. Never kept: one from before says nothing of now.
    alerts: Vec<AlertRow>,
    said: Option<BarCounts>,
    /// The daemon serves threads (its hello lists `GET /s2s/threads`); absent until it said hello.
    threads: Option<bool>,
    tasks: bool,
    /// The daemon judges "Needs you" itself (its hello lists `GET /system/needs-you`).
    judges: bool,
    /// The daemon keeps alerts (its hello lists `GET /alerts`).
    alarms: bool,
    /// The daemon keeps a secret given as an answer (its hello lists `needs.keepSecret`).
    secrets: bool,
    /// The daemon tells of one chat's next ending on asking (its hello lists `agents.tellWhenDone`).
    tells: bool,
    /// Reads asked for and not made yet; a round under way takes them when it is done with its own.
    pending: u32,
    reading: bool,
}

impl Tally {
    fn at_least(&self, floor: MemberTier) -> bool {
        self.tier
            .as_ref()
            .is_some_and(|tier| tier.rank() >= floor.rank())
    }

    fn guest(&self) -> bool {
        matches!(self.tier, Some(MemberTier::Guest))
    }

    fn counts(&self) -> BarCounts {
        let kept = &self.kept;
        BarCounts {
            // Held wakes are a maintainer's to let go (the web's `operates`).
            agents: kept.attention
                + if self.at_least(MemberTier::Maintainer) {
                    kept.held
                } else {
                    0
                },
            workspace: kept.workspace,
            messages: (!self.guest() && self.threads != Some(false))
                .then_some(kept.messages)
                .flatten(),
            running: kept.run_shown && (kept.panels_running || kept.devices_running),
            // A guest answers nothing here: every row resolves on a page the daemon refuses them.
            more: if self.guest() {
                0
            } else {
                kept.rows.iter().filter(|row| counts_on_more(row)).count() as u32
            },
            needs: if self.guest() {
                Vec::new()
            } else {
                kept.rows.clone()
            },
            // Devices and the moon are a maintainer's (the web's Devices floor, and `settings.set`).
            live: kept.live.filter(|_| self.at_least(MemberTier::Maintainer)),
            when_away: kept
                .when_away
                .clone()
                .filter(|_| self.at_least(MemberTier::Maintainer)),
            hands_off: kept.plain(),
            alerts: self.alerts.clone(),
        }
    }
}

/// Whether More's badge counts the row: one somebody owes, the messages aside, which the Contacts tile counts.
fn counts_on_more(row: &NeedsRow) -> bool {
    row.owed && !matches!(row.kind, NeedsKind::Unread | NeedsKind::Contacts)
}

/// What git does not have, by where it is put there: the workspace itself before any other repository.
fn lacks_git(repos: Vec<String>) -> Option<String> {
    let root = repos.iter().position(|repo| repo == "root").unwrap_or(0);
    repos.into_iter().nth(root)
}

/// The daemon's row for the app to word; none for a row the phone has no words for: files that exist only on the cloud
/// machine, which only an app on a computer can mend, and a kind from a newer sandbox.
fn needs_row(row: NeedsYouRow) -> Option<NeedsRow> {
    let bare = |kind: NeedsKind| NeedsRow {
        kind,
        owed: row.owed,
        count: 0,
        subject: None,
        since: None,
        bytes: None,
        detail: None,
    };
    let counted = |kind: NeedsKind, count: u32| NeedsRow {
        count,
        ..bare(kind)
    };
    let named = |kind: NeedsKind, subject: String| NeedsRow {
        subject: Some(subject),
        ..bare(kind)
    };
    Some(match row.what {
        NeedsYouWhat::Disk { pressure } => NeedsRow {
            bytes: Some(pressure.free_bytes),
            ..counted(NeedsKind::Disk, pressure.free_percent())
        },
        NeedsYouWhat::Gpu => bare(NeedsKind::Gpu),
        NeedsYouWhat::Away {
            device,
            since,
            left,
        } => NeedsRow {
            since: Some(since.0 as f64),
            detail: left.as_ref().map(|left| left.reason.clone()),
            ..named(
                match left.map(|left| left.removing) {
                    None => NeedsKind::Away,
                    Some(Removing::Agent) => NeedsKind::Uninstalled,
                    Some(_) => NeedsKind::Unlinked,
                },
                device,
            )
        },
        NeedsYouWhat::CiDisk { device, trouble } => NeedsRow {
            since: Some(trouble.since.0 as f64),
            bytes: Some(trouble.free_bytes),
            detail: Some(trouble.drive),
            ..named(
                match trouble.kind {
                    CiDiskKind::Unkept => NeedsKind::CiDiskUnkept,
                    CiDiskKind::Stopped => NeedsKind::CiDiskStopped,
                    CiDiskKind::Failing => NeedsKind::CiDiskFailing,
                    CiDiskKind::Short => NeedsKind::CiDiskShort,
                    CiDiskKind::Held => NeedsKind::CiDiskHeld,
                    CiDiskKind::Other(_) => return None,
                },
                device,
            )
        },
        NeedsYouWhat::HostBackup {
            device,
            trouble,
            not_on_git,
        } => NeedsRow {
            since: Some(trouble.since.0 as f64),
            detail: lacks_git(not_on_git),
            ..named(
                match trouble.kind {
                    BackupTroubleKind::Damaged if trouble.outside == Some(true) => {
                        NeedsKind::BackupDamagedOutside
                    }
                    BackupTroubleKind::Damaged => NeedsKind::BackupDamaged,
                    BackupTroubleKind::RestoreFailed => NeedsKind::BackupUntrusted,
                    BackupTroubleKind::Doubted => match trouble.doubt.as_deref() {
                        Some("no-workspace") => NeedsKind::BackupNoWorkspace,
                        Some("partial") => NeedsKind::BackupPartial,
                        _ => NeedsKind::BackupSmaller,
                    },
                    BackupTroubleKind::Old => NeedsKind::BackupOld,
                    BackupTroubleKind::OutsideOld => NeedsKind::BackupOutsideOld,
                    BackupTroubleKind::OutsideNone => NeedsKind::BackupOutsideNone,
                    BackupTroubleKind::Other(_) => return None,
                },
                device,
            )
        },
        NeedsYouWhat::Backup { repo } => named(NeedsKind::Backup, repo.repo),
        NeedsYouWhat::NoAccount => bare(NeedsKind::NoAccount),
        NeedsYouWhat::Rebuild => bare(NeedsKind::Rebuild),
        NeedsYouWhat::Apply => bare(NeedsKind::Apply),
        NeedsYouWhat::Building => bare(NeedsKind::Building),
        NeedsYouWhat::Proposal => bare(NeedsKind::Proposal),
        NeedsYouWhat::MovedExtension { reason } => NeedsRow {
            detail: Some(reason),
            ..bare(NeedsKind::MovedExtension)
        },
        NeedsYouWhat::Extensions { count } => counted(NeedsKind::Extensions, count),
        NeedsYouWhat::Sync { devices } => named(NeedsKind::Sync, devices.join(", ")),
        NeedsYouWhat::NoRemote => bare(NeedsKind::NoRemote),
        NeedsYouWhat::Ports { count } => counted(NeedsKind::Ports, count),
        NeedsYouWhat::Update { staged: false } => bare(NeedsKind::Update),
        NeedsYouWhat::Update { staged: true } => bare(NeedsKind::UpdateReady),
        NeedsYouWhat::Access { count } => counted(NeedsKind::Access, count),
        NeedsYouWhat::Unread { count } => counted(NeedsKind::Unread, count),
        NeedsYouWhat::Contacts { count } => counted(NeedsKind::Contacts, count),
        NeedsYouWhat::NoCopy | NeedsYouWhat::Other => return None,
    })
}

/// The alerts the reader still has something to do with: those that wait, in the daemon's order (the soonest to run out
/// first), then those whose answer did not go out, then those missed, as the web's desk fronts them (`alertDesk.ts`).
/// `now` is the phone's clock, which their times are moved onto.
fn alert_rows(read: Alerts, now: i64) -> Vec<AlertRow> {
    let ahead = now - read.now.0;
    let mut rows: Vec<AlertRow> = read
        .alerts
        .into_iter()
        .filter_map(|alert| {
            let failed = alert.outcome.as_ref().filter(|outcome| !outcome.ok);
            let (stands, says) = match (&alert.state, failed) {
                (AlertState::Open, _) => (AlertStands::Open, None),
                (AlertState::Answered, Some(outcome)) => {
                    (AlertStands::Failed, Some(outcome.words.clone()))
                }
                _ if alert.missed == Some(true) => (AlertStands::Missed, None),
                _ => return None,
            };
            let source = alert.source.as_ref();
            Some(AlertRow {
                stands,
                title: source
                    .and_then(|source| source.author.as_ref())
                    .map_or(alert.title, |author| author.name.clone()),
                says: says.or_else(|| source.and_then(|source| source.quote.clone())),
                id: alert.id,
                agent: alert.conversation_id,
                raised_at: (alert.raised_at.0 + ahead) as f64,
                expires_at: (alert.expires_at.0 + ahead) as f64,
            })
        })
        .collect();
    rows.sort_by_key(|row| row.stands as u8);
    rows
}

/// compat(daemon<1.470.0): a daemon that does not judge the list. The phone keeps no rules of its own for it, so the one
/// thing it says is what brings the rest: that sandbox has a newer version.
fn for_older_daemon() -> NeedsYou {
    NeedsYou {
        rows: vec![NeedsYouRow {
            owed: false,
            what: NeedsYouWhat::Update { staged: false },
        }],
    }
}

/// The reads a `workspaceChanged` frame's `paths` make stale: the workspace's changes for a file of its own (the
/// sandbox's unversioned state under `.intentic/` aside), and the settings and how the sandbox runs for theirs. No paths
/// means anything may have moved.
pub(super) fn for_paths(paths: &[String]) -> u32 {
    if paths.is_empty() {
        return reads::CHANGES | reads::SETTINGS | reads::AUDIENCE;
    }
    paths.iter().fold(0, |stale, path| {
        stale
            | match path.strip_prefix(".intentic/") {
                Some("config/settings.json") => reads::CHANGES | reads::SETTINGS | reads::AUDIENCE,
                Some(state) if !state.starts_with("config/") => 0,
                _ => reads::CHANGES,
            }
    })
}

/// The reads a `runtimeChanged` frame's domains make stale, as the web's `runtime-state.ts` maps them.
pub(super) fn for_domains(domains: &[String]) -> u32 {
    domains.iter().fold(0, |stale, domain| {
        stale
            | match domain.as_str() {
                "landings" => reads::CHANGES,
                "messages" => reads::MESSAGES,
                "panels" => reads::PANELS,
                "needs-you" => reads::NEEDS,
                "hosts" => reads::HOSTS,
                "approvals" => reads::HELD,
                "alerts" => reads::ALERTS,
                _ => 0,
            }
    })
}

/// What one read found; a read that failed finds nothing, and the count stays as it was.
enum Found {
    Workspace {
        files: u32,
        by_agent: BTreeMap<String, u32>,
    },
    Messages(u32),
    Panels {
        shown: bool,
        running: bool,
    },
    Devices(bool),
    Needs(Vec<NeedsRow>),
    Settings(Option<WhenAway>),
    Hosts(u32),
    Held(u32),
    HandsOff(bool),
    Alerts(Vec<AlertRow>),
}

/// What a round reads: the bits asked for, for whom, and what the daemon's hello said it serves.
struct Round {
    wanted: u32,
    tier: Option<MemberTier>,
    tasks: bool,
    threads: Option<bool>,
    judges: bool,
    alarms: bool,
}

impl Reads<'_> {
    /// A read this reader's tier is refused reads as `refused`; any other failure as nothing.
    async fn read<O: DeserializeOwned>(&self, path: &str, refused: O) -> Option<O> {
        match self.get::<O>(path).await {
            Ok(answer) => Some(answer),
            Err(SessionError::Http(HttpError::Status { status: 403, .. })) => Some(refused),
            Err(error) => {
                log::info!("count {path}: {error}");
                None
            }
        }
    }
}

/// Puts what a round found in the counts.
fn keep(tally: &mut Tally, found: Vec<Option<Found>>) {
    let kept = &mut tally.kept;
    for found in found.into_iter().flatten() {
        match found {
            Found::Workspace { files, by_agent } => {
                kept.workspace = Some(files);
                kept.uncommitted = by_agent;
            }
            Found::Messages(waiting) => kept.messages = Some(waiting),
            Found::Panels { shown, running } => {
                kept.run_shown = shown;
                kept.panels_running = running;
            }
            Found::Devices(up) => kept.devices_running = up,
            Found::Needs(rows) => kept.rows = rows,
            Found::Settings(when_away) => kept.when_away = when_away,
            Found::Hosts(live) => kept.live = Some(live),
            Found::Held(held) => kept.held = held,
            Found::HandsOff(hands_off) => kept.hands_off = Some(hands_off),
            Found::Alerts(rows) => tally.alerts = rows,
        }
    }
}

impl Client {
    /// `sandbox` is opening: its kept counts are said at once, and read again once its link says hello.
    pub(super) fn counts_for(&self, state: &State, sandbox: &str) {
        let tier = state
            .sandboxes
            .iter()
            .find(|summary| summary.id == sandbox)
            .map(|summary| summary.tier());
        let kept: Kept = self
            .stored(|store| store.get_json(&counts_key(sandbox)))
            .unwrap_or_default();
        if let Ok(mut tally) = self.tally.lock() {
            if tally.sandbox.as_deref() == Some(sandbox) {
                tally.tier = tier;
            } else {
                *tally = Tally {
                    turn: tally.turn + 1,
                    sandbox: Some(sandbox.to_owned()),
                    tier,
                    kept,
                    ..Tally::default()
                };
            }
        }
        self.say_counts();
        conversations::speak(self, self.is_plain(sandbox));
    }

    /// `sandbox` speaks the web's plain words: it is the open one, and runs hands-off.
    pub(super) fn is_plain(&self, sandbox: &str) -> bool {
        self.tally
            .lock()
            .is_ok_and(|tally| tally.sandbox.as_deref() == Some(sandbox) && tally.kept.plain())
    }

    /// Whether `sandbox`, open here or not, runs hands-off: as its counts keep it, else as its daemon says.
    pub(super) async fn runs_hands_off(&self, sandbox: &str) -> bool {
        let kept: Option<Kept> = self.stored(|store| store.get_json(&counts_key(sandbox)));
        if let Some(said) = kept.and_then(|kept| kept.hands_off) {
            return said;
        }
        let read: Result<AudienceRead, SessionError> =
            self.get(sandbox, Way::Any, AUDIENCE.path).await;
        match read {
            Ok(read) => read.hands_off(),
            Err(error) => {
                log::info!("how {sandbox} runs: {error}");
                false
            }
        }
    }

    /// The board was said: its Attention cards are the Agents tile's count (a child's call lifts its host's card,
    /// which is counted once).
    pub(super) fn count_board(&self, sandbox: &str, cards: &[BoardCard]) {
        let attention = cards
            .iter()
            .filter(|card| {
                card.lane == BoardLane::Attention
                    && !card.archived
                    && card.host.is_none()
                    && card.started_here.is_none()
                    && card.others != Some(true)
            })
            .count() as u32;
        self.counted(sandbox, |kept| kept.attention = attention);
    }

    /// The roster read whole came with the automation wakes held for a yes.
    pub(super) fn held_wakes(&self, sandbox: &str, held: u32) {
        self.counted(sandbox, |kept| kept.held = held);
    }

    /// The link said hello: what the daemon serves, and every count read again.
    pub(super) fn counts_hello(&'static self, sandbox: &str, hello: &Hello) {
        let lists = |served: &Option<Vec<String>>, route: &str| {
            served
                .as_ref()
                .is_none_or(|routes| routes.iter().any(|served| served == route))
        };
        let serves = |route: &str| lists(&hello.raw_routes, route);
        if let Ok(mut tally) = self.tally.lock()
            && tally.sandbox.as_deref() == Some(sandbox)
        {
            tally.threads = Some(serves("GET /s2s/threads"));
            tally.tasks = serves("GET /s2s/tasks");
            tally.judges = serves("GET /system/needs-you");
            tally.alarms = serves("GET /alerts");
            tally.secrets = lists(&hello.routes, "needs.keepSecret");
            tally.tells = lists(&hello.routes, "agents.tellWhenDone");
        }
        self.counts_stale(sandbox, reads::ALL);
    }

    /// Whether this reader's answers in `sandbox` may carry secrets: only the open one's daemon has said that it keeps
    /// them.
    pub(super) fn takes_secrets(&self, sandbox: &str) -> bool {
        self.maintains(sandbox) && self.tally.lock().is_ok_and(|tally| tally.secrets)
    }

    /// Whether `sandbox`, the open one, tells of one chat's next ending on asking, by its daemon's own word.
    pub(super) fn tells_when_done(&self, sandbox: &str) -> bool {
        self.tally
            .lock()
            .is_ok_and(|tally| tally.sandbox.as_deref() == Some(sandbox) && tally.tells)
    }

    /// Whether this reader, a maintainer at least, may answer the needs of `sandbox`, the open one.
    pub(super) fn maintains(&self, sandbox: &str) -> bool {
        self.tally.lock().is_ok_and(|tally| {
            tally.sandbox.as_deref() == Some(sandbox) && tally.at_least(MemberTier::Maintainer)
        })
    }

    /// How many files `agent` landed in `sandbox`, the open one, that no commit holds yet, for a reader who may commit
    /// them.
    pub(super) fn uncommitted(&self, sandbox: &str, agent: &str) -> Option<u32> {
        if !self.maintains(sandbox) {
            return None;
        }
        self.tally.lock().ok()?.kept.uncommitted.get(agent).copied()
    }

    /// The reads in `stale` stand on something that moved: they go in the next round, once the frames after this one
    /// have come, and only while the app is in sight.
    pub(super) fn counts_stale(&'static self, sandbox: &str, stale: u32) {
        if stale == 0 {
            return;
        }
        let start = {
            let Ok(mut tally) = self.tally.lock() else {
                return;
            };
            if tally.sandbox.as_deref() != Some(sandbox) {
                return;
            }
            tally.pending |= stale;
            (!std::mem::replace(&mut tally.reading, true)).then_some(tally.turn)
        };
        if let Some(turn) = start {
            let sandbox = sandbox.to_owned();
            self.spawn(async move { self.settle_and_count(sandbox, turn).await });
        }
    }

    /// The Apps tile's computers are due to be asked again: only while the tile shows, for a reader who may run things.
    pub(super) fn devices_due(&'static self, sandbox: &str) {
        let shown = self.tally.lock().is_ok_and(|tally| {
            tally.sandbox.as_deref() == Some(sandbox)
                && tally.kept.run_shown
                && tally.at_least(MemberTier::Maintainer)
        });
        if shown {
            self.counts_stale(sandbox, reads::DEVICES);
        }
    }

    /// The app came back into sight: the reads asked for while it was away go now.
    pub(super) fn counts_in_sight(&'static self) {
        let held = self.tally.lock().ok().and_then(|tally| {
            tally
                .sandbox
                .clone()
                .map(|sandbox| (sandbox, tally.pending))
        });
        if let Some((sandbox, pending)) = held {
            self.counts_stale(&sandbox, pending);
        }
    }

    /// Rounds of reads, each once the frames after the one that asked have come, until none is asked for.
    async fn settle_and_count(&'static self, sandbox: String, turn: u64) {
        // allow(product-polling): each round answers a frame of the sandbox's stream, after a pause that lets the frames
        // beside it come; with none waiting it ends
        loop {
            tokio::time::sleep(SETTLE).await;
            let visible = self.state().await.visible == Some(true);
            let ready = visible && self.daemon(&sandbox).await.is_some();
            let round = {
                let Ok(mut tally) = self.tally.lock() else {
                    return;
                };
                if tally.turn != turn {
                    return;
                }
                if !ready || tally.pending == 0 {
                    // Left pending for the app's return (`counts_in_sight`) or the link's next hello.
                    tally.reading = false;
                    return;
                }
                let wanted = std::mem::take(&mut tally.pending);
                Round {
                    wanted,
                    tier: tally.tier.clone(),
                    tasks: tally.tasks,
                    threads: tally.threads,
                    judges: tally.judges,
                    alarms: tally.alarms,
                }
            };
            let reads = Reads {
                client: self,
                sandbox: sandbox.clone(),
            };
            let found = self.count_round(reads, round).await;
            self.counted_in(&sandbox, Some(turn), |tally| keep(tally, found));
        }
    }

    /// One round: each wanted read this reader's tier is shown, at once.
    async fn count_round(
        &self,
        daemon: Reads<'_>,
        Round {
            wanted,
            tier,
            tasks,
            threads,
            judges,
            alarms,
        }: Round,
    ) -> Vec<Option<Found>> {
        let rank = tier.as_ref().map_or(0, MemberTier::rank);
        let at_least = |floor: MemberTier| rank >= floor.rank();
        let guest = matches!(tier, Some(MemberTier::Guest));
        let wants = |read: u32| wanted & read != 0;
        let daemon = &daemon;
        let mut round: Vec<BoxFuture<'_, Option<Found>>> = Vec::new();
        if wants(reads::CHANGES) {
            round.push(Box::pin(async move {
                let changes: GitChanges =
                    daemon.read(GIT_CHANGES.path, GitChanges::default()).await?;
                Some(Found::Workspace {
                    files: changes.recordable(),
                    by_agent: changes.by_agent(),
                })
            }));
        }
        if wants(reads::MESSAGES) && !guest && threads != Some(false) {
            round.push(Box::pin(async move {
                let list: S2sThreads = daemon.get(THREADS.path).await.ok()?;
                let held: Option<S2sTasks> = if tasks {
                    daemon.get(TASKS.path).await.ok()
                } else {
                    None
                };
                Some(Found::Messages(list.waiting(held.as_ref())))
            }));
        }
        // Run is a maintainer's: it starts programs on the owner's computers.
        let runs = at_least(MemberTier::Maintainer);
        if wants(reads::PANELS) && runs {
            round.push(Box::pin(async move {
                let panels: Panels = daemon.get(PANELS.path).await.ok()?;
                Some(Found::Panels {
                    shown: !panels.is_empty(),
                    running: panels.running(),
                })
            }));
        }
        if wants(reads::DEVICES) && runs {
            round.push(Box::pin(async move {
                let targets: RunTargets = daemon.get(RUN_TARGETS.path).await.ok()?;
                let asked = targets.devices_to_ask();
                let answers = join_all(asked.iter().map(|device| async move {
                    let path = format!("{}{}", RUNS_ACTIVE.path, runs_query(device));
                    daemon.get::<DeviceRuns>(&path).await
                }))
                .await;
                Some(Found::Devices(answers.iter().flatten().any(DeviceRuns::up)))
            }));
        }
        if !guest {
            if wants(reads::NEEDS) {
                round.push(Box::pin(async move {
                    let needs: NeedsYou = if judges {
                        daemon.get(NEEDS_YOU.path).await.ok()?
                    } else {
                        for_older_daemon()
                    };
                    Some(Found::Needs(
                        needs.rows.into_iter().filter_map(needs_row).collect(),
                    ))
                }));
            }
            if wants(reads::SETTINGS) {
                round.push(Box::pin(async move {
                    let settings: SettingsRead = daemon.get(SETTINGS.path).await.ok()?;
                    Some(Found::Settings(away_of(&settings)))
                }));
            }
            if wants(reads::HOSTS) {
                round.push(Box::pin(async move {
                    let hosts: Hosts = daemon.get(HOSTS.path).await.ok()?;
                    Some(Found::Hosts(hosts.live()))
                }));
            }
        }
        if wants(reads::AUDIENCE) {
            round.push(Box::pin(async move {
                let read: AudienceRead = daemon.get(AUDIENCE.path).await.ok()?;
                Some(Found::HandsOff(read.hands_off()))
            }));
        }
        if wants(reads::HELD) {
            round.push(Box::pin(async move {
                let list: AgentsList = daemon.get(AGENTS.path).await.ok()?;
                Some(Found::Held(list.held.len() as u32))
            }));
        }
        // An alert is a maintainer's to answer.
        if wants(reads::ALERTS) && alarms && runs {
            round.push(Box::pin(async move {
                let list: Alerts = daemon.get(ALERTS.path).await.ok()?;
                Some(Found::Alerts(alert_rows(list, now_millis() as i64)))
            }));
        }
        let found = join_all(round).await;
        log::debug!("counted {}: {} reads", daemon.sandbox, found.len());
        found
    }

    /// Changes the open sandbox's kept counts and says them when the bar's numbers moved.
    fn counted(&self, sandbox: &str, change: impl FnOnce(&mut Kept)) {
        self.counted_in(sandbox, None, |tally| change(&mut tally.kept));
    }

    /// The same, where the counts are still those of `turn`. Where the sandbox turned out to run another way, its rows and
    /// its board are said again in the other words.
    fn counted_in(&self, sandbox: &str, turn: Option<u64>, change: impl FnOnce(&mut Tally)) {
        let Ok(mut tally) = self.tally.lock() else {
            return;
        };
        if tally.sandbox.as_deref() != Some(sandbox) || turn.is_some_and(|turn| turn != tally.turn)
        {
            return;
        }
        let before = tally.kept.clone();
        change(&mut tally);
        if tally.kept != before {
            let kept = tally.kept.clone();
            self.stored(|store| store.put_json(&counts_key(sandbox), &kept));
        }
        let plain = tally.kept.plain();
        drop(tally);
        self.say_counts();
        if plain != before.plain() {
            conversations::speak(self, plain);
            self.say_kept_board(sandbox);
        }
    }

    fn say_counts(&self) {
        let said = {
            let Ok(mut tally) = self.tally.lock() else {
                return;
            };
            let Some(sandbox) = tally.sandbox.clone() else {
                return;
            };
            let counts = tally.counts();
            if tally.said.as_ref() == Some(&counts) {
                return;
            }
            tally.said = Some(counts.clone());
            (sandbox, counts)
        };
        self.emit(Event::Counts {
            sandbox: said.0,
            counts: said.1,
        });
    }

    /// Says the owner is leaving the open sandbox, or is still there after all (redesign area 3b): the setting read fresh
    /// and written back with only `leftAt` moved, as the web's moon writes it. The moon says it at once; the write's own
    /// `workspaceChanged` frame reads it again.
    pub(super) async fn leave(&'static self, leaving: bool) -> Result<Outcome, SessionError> {
        let sandbox = self.open_sandbox().await?;
        let mut settings: serde_json::Value = self.read(&sandbox, SETTINGS.path).await?;
        // Moved in the JSON as it was served, so a field this app does not know goes back as it came.
        let mut away = settings
            .get_mut("whenAway")
            .map(serde_json::Value::take)
            .filter(serde_json::Value::is_object)
            .ok_or_else(|| {
                SessionError::Http(HttpError::Decode(
                    "the settings carry no whenAway".to_owned(),
                ))
            })?;
        if let Some(fields) = away.as_object_mut() {
            if leaving {
                fields.insert("leftAt".to_owned(), now_millis().into());
            } else {
                fields.remove("leftAt");
            }
        }
        let change = serde_json::json!({ "whenAway": away });
        let when_away = serde_json::from_value::<SettingsRead>(change.clone())
            .ok()
            .and_then(|read| away_of(&read));
        let _: serde_json::Value = self.call(&sandbox, SETTINGS_PATCH.path, &change).await?;
        self.counted(&sandbox, |kept| kept.when_away = when_away);
        Ok(Outcome::Done)
    }

    pub(super) fn forget_counts(&self) {
        if let Ok(mut tally) = self.tally.lock() {
            *tally = Tally {
                turn: tally.turn + 1,
                ..Tally::default()
            };
        }
    }
}

/// What agents do while the owner is away, as the moon reads it (redesign area 3b).
fn away_of(settings: &SettingsRead) -> Option<WhenAway> {
    let away = settings.when_away.as_ref()?;
    Some(WhenAway {
        carry_on: away.carry_on,
        after_minutes: away.after_minutes,
        defer: away.questions == "defer",
        left_at: away.left_at.map(|at| at as f64),
    })
}

fn now_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| since.as_millis() as u64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_moon_reads_what_agents_do_while_the_owner_is_away() {
        let read = |json: serde_json::Value| away_of(&serde_json::from_value(json).unwrap());
        assert_eq!(
            read(
                serde_json::json!({ "whenAway": { "carryOn": true, "afterMinutes": 45, "questions": "defer", "leftAt": 1765700000000_u64 } })
            ),
            Some(WhenAway {
                carry_on: true,
                after_minutes: 45,
                defer: true,
                left_at: Some(1_765_700_000_000.0),
            })
        );
        // A daemon from before it, which kept night hours: no moon.
        assert_eq!(
            read(
                serde_json::json!({ "nightHours": { "daily": true, "from": "23:00", "to": "07:00", "questions": "decide" } })
            ),
            None
        );
    }

    #[test]
    fn a_workspace_file_or_ref_makes_the_changes_stale_and_state_files_their_own_reads() {
        let paths =
            |list: &[&str]| for_paths(&list.iter().map(|p| (*p).to_owned()).collect::<Vec<_>>());
        assert_eq!(paths(&["src/a.ts"]), reads::CHANGES);
        assert_eq!(paths(&[".intentic/records/turns/x.json"]), 0);
        assert_eq!(
            paths(&[".intentic/config/settings.json"]),
            reads::CHANGES | reads::SETTINGS | reads::AUDIENCE
        );
        assert_ne!(paths(&[]) & reads::CHANGES, 0);
        let domains =
            |list: &[&str]| for_domains(&list.iter().map(|d| (*d).to_owned()).collect::<Vec<_>>());
        assert_eq!(domains(&["messages", "ports"]), reads::MESSAGES);
        assert_eq!(
            domains(&["hosts", "needs-you"]),
            reads::HOSTS | reads::NEEDS
        );
        assert_eq!(domains(&["approvals"]), reads::HELD);
        assert_eq!(domains(&["alerts"]), reads::ALERTS);
    }

    #[test]
    fn what_git_does_not_have_says_where_it_is_put_there() {
        let detail = |lacks: serde_json::Value| {
            let row = serde_json::from_value(serde_json::json!({
                "kind": "hostBackup", "owed": false, "device": "rig",
                "trouble": { "kind": "outsideNone", "since": 7 }, "notOnGit": lacks,
            }));
            needs_row(row.unwrap()).unwrap().detail
        };
        assert_eq!(
            detail(serde_json::json!(["my-app", "root"])).as_deref(),
            Some("root")
        );
        assert_eq!(
            detail(serde_json::json!(["my-app"])).as_deref(),
            Some("my-app")
        );
        // A daemon from before it names none.
        assert_eq!(detail(serde_json::json!([])), None);
    }

    #[test]
    fn the_bar_counts_what_this_reader_is_shown() {
        let rows: Vec<NeedsRow> = [
            (true, NeedsYouWhat::Rebuild),
            (false, NeedsYouWhat::Building),
            (true, NeedsYouWhat::Unread { count: 2 }),
        ]
        .into_iter()
        .filter_map(|(owed, what)| needs_row(NeedsYouRow { owed, what }))
        .collect();
        let mut tally = Tally {
            tier: Some(MemberTier::Writer),
            kept: Kept {
                attention: 3,
                held: 2,
                workspace: Some(6),
                messages: Some(2),
                run_shown: true,
                panels_running: true,
                rows: rows.clone(),
                live: Some(2),
                when_away: Some(WhenAway {
                    carry_on: true,
                    after_minutes: 45,
                    defer: false,
                    left_at: None,
                }),
                ..Kept::default()
            },
            threads: Some(true),
            ..Tally::default()
        };
        assert_eq!(
            tally.counts(),
            BarCounts {
                agents: 3,
                workspace: Some(6),
                messages: Some(2),
                running: true,
                // The rebuild: a build under way is owed by nobody, and the threads are the Contacts tile's.
                more: 1,
                needs: rows,
                // A writer is shown no Devices and may not change what agents do while the owner is away.
                live: None,
                when_away: None,
                hands_off: false,
                alerts: Vec::new(),
            }
        );
        tally.tier = Some(MemberTier::Owner);
        let owner = tally.counts();
        assert_eq!(owner.agents, 5);
        assert_eq!(owner.live, Some(2));
        assert_eq!(owner.when_away.map(|away| away.after_minutes), Some(45));
        // A daemon that serves no threads has no Messages tile; a guest has none, and no "Needs you".
        tally.threads = Some(false);
        assert_eq!(tally.counts().messages, None);
        tally.threads = Some(true);
        tally.tier = Some(MemberTier::Guest);
        let guest = tally.counts();
        assert_eq!((guest.messages, guest.more), (None, 0));
        assert!(guest.needs.is_empty());
        // How the sandbox runs is said to everyone: it picks the words they read.
        tally.kept.hands_off = Some(true);
        assert!(tally.counts().hands_off);
    }

    #[test]
    fn an_alert_is_said_while_the_reader_has_something_to_do_with_it() {
        let samples: serde_json::Value =
            serde_json::from_str(include_str!("../wire/samples/counts.json")).unwrap();
        let read: Alerts =
            serde_json::from_value(samples["AlertsListSchema"]["one of each"].clone()).unwrap();
        let ahead = 5_000;
        let rows = alert_rows(read.clone(), read.now.0 + ahead);
        let said: Vec<_> = rows
            .iter()
            .map(|row| {
                (
                    row.id.as_str(),
                    row.stands,
                    row.title.as_str(),
                    row.says.as_deref(),
                )
            })
            .collect();
        assert_eq!(
            said,
            [
                (
                    "alr_reply",
                    AlertStands::Open,
                    "Lin",
                    Some("Which agent editor do you use?")
                ),
                (
                    "alr_deploy",
                    AlertStands::Open,
                    "Deploy waits for you",
                    None
                ),
                (
                    "alr_failed",
                    AlertStands::Failed,
                    "Ada",
                    Some("The post was removed")
                ),
                (
                    "alr_missed",
                    AlertStands::Missed,
                    "Grace",
                    Some("Anyone here on Linux?")
                ),
            ]
        );
        assert_eq!(rows[0].agent.as_deref(), Some("cnv_growth"));
        // On the phone's clock, five seconds ahead of the sandbox's.
        assert_eq!(
            rows[0].expires_at,
            (read.alerts[0].expires_at.0 + ahead) as f64
        );
    }

    #[test]
    fn a_daemon_that_does_not_judge_the_list_is_said_to_have_an_update() {
        let rows: Vec<NeedsRow> = for_older_daemon()
            .rows
            .into_iter()
            .filter_map(needs_row)
            .collect();
        assert_eq!(
            rows.iter()
                .map(|row| (row.kind, row.owed))
                .collect::<Vec<_>>(),
            [(NeedsKind::Update, false)]
        );
    }
}
