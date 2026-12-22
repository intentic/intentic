//! The bottom bar's counts for the open sandbox (redesign area 2), as the web's rail tiles count them
//! (`shell/rail/sectionTiles.ts`): Agents, what needs the reader (the board's Attention cards and the automation wakes
//! held for a yes); Workspace, the files changed and not committed (`recordableTotal`); Messages, unread threads,
//! contact requests and contacts' tasks waiting for an Allow; Run, whether something it started runs; More, what the
//! web's "Needs you" list (`sandboxAttention.ts`) holds beside those.
//!
//! Nothing here polls the daemon but the Apps tile's computers, every 30 s as the web does, and only while the app is
//! in sight: each count is read once the link says hello, and again when the `/events` stream says what it stands on
//! moved (a workspace path, a ref, a runtime domain). Reads asked for within half a second go as one round. What was
//! read is kept per sandbox, so a cold start says the last counts with the board.

use super::Client;
use crate::bridge::{
    BarCounts, BoardCard, BoardLane, Event, NeedsKind, NeedsRow, NightHours, Outcome,
};
use crate::net::{Auth, HttpError};
use crate::session::SessionError;
use crate::wire::agents::{AGENTS, AgentsList};
use crate::wire::counts::{
    ACCESS_REQUESTS, AccessRequests, BACKUP, Backup, DISK, DeviceRuns, DiskPressure, ENVIRONMENT,
    EXTENSIONS, Environment, Extensions, HOSTS, Hosts, PANELS, Panels, RUN_TARGETS, RUNS_ACTIVE,
    RunTargets, S2sTasks, S2sThreads, SETTINGS, SETTINGS_SET, SYNC, SettingsRead, SyncStatus,
    TASKS, THREADS, runs_query,
};
use crate::wire::events::Hello;
use crate::wire::git::{CHANGES as GIT_CHANGES, GitChanges};
use crate::wire::session::MemberTier;
use futures_util::future::{BoxFuture, join_all};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use std::time::Duration;

/// What a round of reads refreshes, one bit per read.
pub(super) mod reads {
    pub const CHANGES: u32 = 1 << 0;
    pub const MESSAGES: u32 = 1 << 1;
    pub const PANELS: u32 = 1 << 2;
    pub const DEVICES: u32 = 1 << 3;
    pub const DISK: u32 = 1 << 4;
    /// The settings: the GPU pause, and the night hours (redesign area 3b).
    pub const SETTINGS: u32 = 1 << 5;
    pub const HOSTS: u32 = 1 << 6;
    pub const SYNC: u32 = 1 << 7;
    pub const BACKUP: u32 = 1 << 8;
    pub const ENVIRONMENT: u32 = 1 << 9;
    pub const EXTENSIONS: u32 = 1 << 10;
    pub const ACCESS: u32 = 1 << 11;
    pub const HELD: u32 = 1 << 12;
    pub const ALL: u32 = (1 << 13) - 1;
}

/// How long a round waits for the frames after the one that asked for it, so a burst of them is one read.
const SETTLE: Duration = Duration::from_millis(500);
/// How often the Apps tile's computers are asked what runs (the web's `RUNS_RAIL_POLL_MS`).
pub(super) const DEVICES_EVERY: Duration = Duration::from_secs(30);

fn counts_key(sandbox: &str) -> String {
    format!("counts:{sandbox}")
}

/// What the "Needs you" list holds beside the bar's own tiles, one row each as the web's Menu lists them.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
struct Needs {
    disk: bool,
    gpu: bool,
    away: u32,
    sync: bool,
    backup: u32,
    rebuild: bool,
    proposal: bool,
    extensions: bool,
    access: bool,
    // Redesign area 3 (shell): what More's rows say of each, beside the flags and counts the bar counts. Defaulted, so
    // counts kept by a core from before read.
    #[serde(default)]
    words: NeedsWords,
}

/// What the web's sentences for the "Needs you" rows name (redesign area 3).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
struct NeedsWords {
    /// The disk's free bytes and the percent of it free, while it presses.
    disk_free: Option<(f64, u32)>,
    /// Each away computer and its last connection.
    away: Vec<(String, Option<f64>)>,
    /// The computers whose sync watcher stopped.
    sync_on: Vec<String>,
    /// The repositories a problem kept from their remote.
    backup: Vec<String>,
    extensions: u32,
    access: u32,
}

impl Needs {
    fn rows(&self) -> u32 {
        [
            self.disk,
            self.gpu,
            self.sync,
            self.rebuild,
            self.proposal,
            self.extensions,
            self.access,
        ]
        .into_iter()
        .map(u32::from)
        .sum::<u32>()
            + self.away
            + self.backup
    }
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
    needs: Needs,
    // Redesign area 3 (shell): the Messages count's parts that More's "Needs you" names.
    #[serde(default)]
    unread: u32,
    #[serde(default)]
    contacts: u32,
    // Redesign area 3b (shell): More's Devices row and the board's moon.
    #[serde(default)]
    live: Option<u32>,
    #[serde(default)]
    night: Option<NightHours>,
}

/// The open sandbox's counts and the reads that keep them.
#[derive(Default)]
pub(super) struct Tally {
    sandbox: Option<String>,
    tier: Option<MemberTier>,
    kept: Kept,
    said: Option<BarCounts>,
    /// The daemon serves threads (its hello lists `GET /s2s/threads`); absent until it said hello.
    threads: Option<bool>,
    tasks: bool,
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
            more: if self.guest() { 0 } else { kept.needs.rows() },
            needs: if self.guest() {
                Vec::new()
            } else {
                self.needs_rows()
            },
            // Devices and the hours are a maintainer's (the web's Devices floor, and `settings.set`).
            live: kept.live.filter(|_| self.at_least(MemberTier::Maintainer)),
            night: kept
                .night
                .clone()
                .filter(|_| self.at_least(MemberTier::Maintainer)),
        }
    }

    /// More's "Needs you" rows (redesign area 3), in the web's order (`sandboxAttention.ts`): the disk, the GPU, the
    /// away computers, the backups, the environment, the extensions, sync, who asks for access, then the messages.
    fn needs_rows(&self) -> Vec<NeedsRow> {
        let kept = &self.kept;
        let needs = &kept.needs;
        let words = &needs.words;
        let row = |kind: NeedsKind, count: u32| NeedsRow {
            kind,
            count,
            subject: None,
            since: None,
            bytes: None,
        };
        let mut rows = Vec::new();
        if needs.disk {
            let (free, percent) = words.disk_free.unwrap_or((0.0, 0));
            rows.push(NeedsRow {
                bytes: Some(free),
                ..row(NeedsKind::Disk, percent)
            });
        }
        if needs.gpu {
            rows.push(row(NeedsKind::Gpu, 0));
        }
        for (computer, since) in words.away.iter().take(needs.away as usize) {
            rows.push(NeedsRow {
                subject: Some(computer.clone()),
                since: *since,
                ..row(NeedsKind::Away, 1)
            });
        }
        for repo in words.backup.iter().take(needs.backup as usize) {
            rows.push(NeedsRow {
                subject: Some(repo.clone()),
                ..row(NeedsKind::Backup, 1)
            });
        }
        if needs.rebuild {
            rows.push(row(NeedsKind::Rebuild, 0));
        }
        if needs.proposal {
            rows.push(row(NeedsKind::Proposal, 0));
        }
        if needs.extensions {
            rows.push(row(NeedsKind::Extensions, words.extensions.max(1)));
        }
        if needs.sync {
            rows.push(NeedsRow {
                subject: Some(words.sync_on.join(", ")),
                ..row(NeedsKind::Sync, 0)
            });
        }
        if needs.access {
            rows.push(row(NeedsKind::Access, words.access.max(1)));
        }
        if self.threads != Some(false) {
            if kept.unread > 0 {
                rows.push(row(NeedsKind::Unread, kept.unread));
            }
            // Contact requests are a maintainer's to answer.
            if kept.contacts > 0 && self.at_least(MemberTier::Maintainer) {
                rows.push(row(NeedsKind::Contacts, kept.contacts));
            }
        }
        rows
    }
}

/// The reads a `workspaceChanged` frame's `paths` make stale: the workspace's changes for a file of its own (the
/// sandbox's unversioned state under `.intentic/` aside), and the settings, environment or extensions a file of the
/// sandbox's configuration feeds. No paths means anything may have moved.
pub(super) fn for_paths(paths: &[String]) -> u32 {
    if paths.is_empty() {
        return reads::CHANGES | reads::SETTINGS | reads::ENVIRONMENT | reads::EXTENSIONS;
    }
    paths.iter().fold(0, |stale, path| {
        let Some(state) = path.strip_prefix(".intentic/") else {
            return stale | reads::CHANGES;
        };
        let mut stale = stale;
        if state.starts_with("config/") {
            stale |= reads::CHANGES;
        }
        if state == "config/settings.json" {
            stale |= reads::SETTINGS;
        }
        if state.contains("environment")
            || state.starts_with("nix/")
            || state.contains("runtime-installs")
            || state == "config/capabilities.json"
        {
            stale |= reads::ENVIRONMENT;
        }
        if state.contains("extension") || state == "config/capabilities.json" {
            stale |= reads::EXTENSIONS;
        }
        stale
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
                "disk" => reads::DISK,
                "hosts" => reads::HOSTS | reads::SYNC,
                "sync" => reads::SYNC,
                "backup" => reads::BACKUP,
                "gpu-pause" => reads::SETTINGS,
                "environment" => reads::ENVIRONMENT,
                "grants" => reads::EXTENSIONS,
                "access-requests" => reads::ACCESS,
                "approvals" => reads::HELD,
                _ => 0,
            }
    })
}

/// What one read found; a read that failed finds nothing, and the count stays as it was.
enum Found {
    Workspace(u32),
    Messages {
        waiting: u32,
        unread: u32,
        contacts: u32,
    },
    Panels {
        shown: bool,
        running: bool,
    },
    Devices(bool),
    /// The free bytes and percent while the disk presses.
    Disk(Option<(f64, u32)>),
    Settings {
        gpu: bool,
        night: Option<NightHours>,
    },
    Hosts {
        away: Vec<(String, Option<f64>)>,
        live: u32,
    },
    Sync(Vec<String>),
    Backup(Vec<String>),
    Environment {
        rebuild: bool,
        proposal: bool,
    },
    Extensions(u32),
    Access(u32),
    Held(u32),
}

/// The open sandbox's daemon, for one round.
struct Daemon<'a> {
    http: &'a crate::net::Http,
    base: String,
    token: String,
}

impl Daemon<'_> {
    async fn get<O: DeserializeOwned>(&self, path: &str) -> Result<O, HttpError> {
        self.http
            .json::<O>(
                reqwest::Method::GET,
                &format!("{}{path}", self.base),
                Auth::Bearer(&self.token),
                &[],
                None::<&()>,
            )
            .await
            .map(|answer| answer.value)
    }

    /// A read this reader's tier is refused reads as `refused`; any other failure as nothing.
    async fn read<O: DeserializeOwned>(&self, path: &str, refused: O) -> Option<O> {
        match self.get::<O>(path).await {
            Ok(answer) => Some(answer),
            Err(HttpError::Status { status: 403, .. }) => Some(refused),
            Err(error) => {
                log::info!("count {path}: {error}");
                None
            }
        }
    }
}

impl Client {
    /// `sandbox` is opening: its kept counts are said at once, and read again once its link says hello.
    pub(super) async fn counts_for(&self, sandbox: &str) {
        let tier = {
            let state = self.state.lock().await;
            let listed: Vec<crate::wire::platform::SandboxSummary> = if state.sandboxes.is_empty() {
                self.stored(|store| store.get_json(super::SANDBOXES))
                    .unwrap_or_default()
            } else {
                state.sandboxes.clone()
            };
            listed
                .iter()
                .find(|summary| summary.id == sandbox)
                .map(|summary| summary.tier())
        };
        let kept: Kept = self
            .stored(|store| store.get_json(&counts_key(sandbox)))
            .unwrap_or_default();
        if let Ok(mut tally) = self.tally.lock() {
            if tally.sandbox.as_deref() == Some(sandbox) {
                tally.tier = tier;
            } else {
                *tally = Tally {
                    sandbox: Some(sandbox.to_owned()),
                    tier,
                    kept,
                    ..Tally::default()
                };
            }
        }
        self.say_counts();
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
        let serves = |route: &str| {
            hello
                .raw_routes
                .as_ref()
                .is_none_or(|routes| routes.iter().any(|served| served == route))
        };
        if let Ok(mut tally) = self.tally.lock()
            && tally.sandbox.as_deref() == Some(sandbox)
        {
            tally.threads = Some(serves("GET /s2s/threads"));
            tally.tasks = serves("GET /s2s/tasks");
        }
        self.counts_stale(sandbox, reads::ALL);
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
            !std::mem::replace(&mut tally.reading, true)
        };
        if start {
            let sandbox = sandbox.to_owned();
            tokio::spawn(async move { self.settle_and_count(sandbox).await });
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

    /// A round of reads, once the frames after the one that asked have come. Reads asked for while it ran start the
    /// next round when it is done.
    async fn settle_and_count(&'static self, sandbox: String) {
        tokio::time::sleep(SETTLE).await;
        let visible = self.state.lock().await.visible;
        let daemon = self.daemon(&sandbox).await;
        let round = {
            let Ok(mut tally) = self.tally.lock() else {
                return;
            };
            let ours = tally.sandbox.as_deref() == Some(sandbox.as_str());
            if !ours || !visible || daemon.is_none() || tally.pending == 0 {
                // Left pending for the app's return (`counts_in_sight`) or the link's next hello.
                tally.reading = false;
                if !ours {
                    tally.pending = 0;
                }
                return;
            }
            let wanted = std::mem::take(&mut tally.pending);
            (wanted, tally.tier.clone(), tally.tasks, tally.threads)
        };
        let Some((base, token)) = daemon else {
            return;
        };
        let found = self
            .count_round(
                Daemon {
                    http: &self.http,
                    base,
                    token,
                },
                &sandbox,
                round,
            )
            .await;
        self.counted(&sandbox, |kept| {
            for found in found.into_iter().flatten() {
                match found {
                    Found::Workspace(files) => kept.workspace = Some(files),
                    Found::Messages {
                        waiting,
                        unread,
                        contacts,
                    } => {
                        kept.messages = Some(waiting);
                        kept.unread = unread;
                        kept.contacts = contacts;
                    }
                    Found::Panels { shown, running } => {
                        kept.run_shown = shown;
                        kept.panels_running = running;
                    }
                    Found::Devices(up) => kept.devices_running = up,
                    Found::Disk(low) => {
                        kept.needs.disk = low.is_some();
                        kept.needs.words.disk_free = low;
                    }
                    Found::Settings { gpu, night } => {
                        kept.needs.gpu = gpu;
                        kept.night = night;
                    }
                    Found::Hosts { away, live } => {
                        kept.needs.away = away.len() as u32;
                        kept.needs.words.away = away;
                        kept.live = Some(live);
                    }
                    Found::Sync(stopped) => {
                        kept.needs.sync = !stopped.is_empty();
                        kept.needs.words.sync_on = stopped;
                    }
                    Found::Backup(problems) => {
                        kept.needs.backup = problems.len() as u32;
                        kept.needs.words.backup = problems;
                    }
                    Found::Environment { rebuild, proposal } => {
                        kept.needs.rebuild = rebuild;
                        kept.needs.proposal = proposal;
                    }
                    Found::Extensions(waiting) => {
                        kept.needs.extensions = waiting > 0;
                        kept.needs.words.extensions = waiting;
                    }
                    Found::Access(asked) => {
                        kept.needs.access = asked > 0;
                        kept.needs.words.access = asked;
                    }
                    Found::Held(held) => kept.held = held,
                }
            }
        });
        let again = match self.tally.lock() {
            Ok(mut tally) => {
                tally.reading = false;
                std::mem::take(&mut tally.pending)
            }
            Err(_) => 0,
        };
        self.counts_stale(&sandbox, again);
    }

    /// One round: each wanted read this reader's tier is shown, at once.
    async fn count_round(
        &self,
        daemon: Daemon<'_>,
        sandbox: &str,
        (wanted, tier, tasks, threads): (u32, Option<MemberTier>, bool, Option<bool>),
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
                Some(Found::Workspace(changes.recordable()))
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
                Some(Found::Messages {
                    waiting: list.waiting(held.as_ref()),
                    unread: list.unread_threads(),
                    contacts: list.requests(),
                })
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
            if wants(reads::DISK) && at_least(MemberTier::Maintainer) {
                round.push(Box::pin(async move {
                    let pressure: Option<DiskPressure> = daemon.get(DISK.path).await.ok();
                    Some(Found::Disk(pressure.filter(DiskPressure::pressing).map(
                        |pressure| (pressure.free_bytes, pressure.free_percent()),
                    )))
                }));
            }
            if wants(reads::SETTINGS) {
                round.push(Box::pin(async move {
                    let settings: SettingsRead = daemon.get(SETTINGS.path).await.ok()?;
                    Some(Found::Settings {
                        gpu: settings.gpu_paused(),
                        night: night_of(&settings),
                    })
                }));
            }
            if wants(reads::HOSTS) {
                round.push(Box::pin(async move {
                    let hosts: Hosts = daemon.get(HOSTS.path).await.ok()?;
                    Some(Found::Hosts {
                        away: hosts.away_since(),
                        live: hosts.live(),
                    })
                }));
            }
            if wants(reads::SYNC) {
                round.push(Box::pin(async move {
                    let sync: SyncStatus = daemon.get(SYNC.path).await.ok()?;
                    Some(Found::Sync(sync.stopped_on()))
                }));
            }
            if wants(reads::BACKUP) {
                round.push(Box::pin(async move {
                    let backup: Backup = daemon.get(BACKUP.path).await.ok()?;
                    Some(Found::Backup(backup.problem_repos()))
                }));
            }
            if wants(reads::ENVIRONMENT) {
                round.push(Box::pin(async move {
                    let environment: Environment = daemon.get(ENVIRONMENT.path).await.ok()?;
                    Some(Found::Environment {
                        rebuild: environment.rebuild_needed(),
                        proposal: environment.proposed(),
                    })
                }));
            }
            if wants(reads::EXTENSIONS) && at_least(MemberTier::Maintainer) {
                round.push(Box::pin(async move {
                    let extensions: Extensions = daemon.get(EXTENSIONS.path).await.ok()?;
                    Some(Found::Extensions(extensions.waiting()))
                }));
            }
            if wants(reads::ACCESS) && at_least(MemberTier::Owner) {
                round.push(Box::pin(async move {
                    let asked: AccessRequests = daemon.get(ACCESS_REQUESTS.path).await.ok()?;
                    Some(Found::Access(asked.count()))
                }));
            }
        }
        if wants(reads::HELD) {
            round.push(Box::pin(async move {
                let list: AgentsList = daemon.get(AGENTS.path).await.ok()?;
                Some(Found::Held(list.held.len() as u32))
            }));
        }
        let found = join_all(round).await;
        log::debug!("counted {sandbox}: {} reads", found.len());
        found
    }

    /// Changes the open sandbox's kept counts and says them when the bar's numbers moved.
    fn counted(&self, sandbox: &str, change: impl FnOnce(&mut Kept)) {
        let Ok(mut tally) = self.tally.lock() else {
            return;
        };
        if tally.sandbox.as_deref() != Some(sandbox) {
            return;
        }
        let before = tally.kept.clone();
        change(&mut tally.kept);
        if tally.kept != before {
            let kept = tally.kept.clone();
            self.stored(|store| store.put_json(&counts_key(sandbox), &kept));
        }
        drop(tally);
        self.say_counts();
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

    /// Begins a night by hand in the open sandbox, or ends the one begun by hand (redesign area 3b): the settings read
    /// fresh and written back whole with only `nightHours.asleepSince` moved, as the web's `patch` writes them. The moon
    /// says the new hours at once; the write's own `workspaceChanged` frame reads them again.
    pub(super) async fn night(&'static self, begin: bool) -> Result<Outcome, SessionError> {
        let sandbox = self.open_sandbox().await?;
        let mut settings: serde_json::Value = self.read(&sandbox, SETTINGS.path).await?;
        let hours = settings
            .get_mut("nightHours")
            .and_then(serde_json::Value::as_object_mut)
            .ok_or_else(|| {
                SessionError::Http(HttpError::Decode(
                    "the settings carry no nightHours".to_owned(),
                ))
            })?;
        if begin {
            hours.insert("asleepSince".to_owned(), now_millis().into());
        } else {
            hours.remove("asleepSince");
        }
        let night = serde_json::from_value::<SettingsRead>(settings.clone())
            .ok()
            .and_then(|read| night_of(&read));
        let _: serde_json::Value = self.call(&sandbox, SETTINGS_SET.path, &settings).await?;
        self.counted(&sandbox, |kept| kept.night = night);
        Ok(Outcome::Done)
    }

    pub(super) fn forget_counts(&self) {
        if let Ok(mut tally) = self.tally.lock() {
            *tally = Tally::default();
        }
    }
}

/// The night hours as the moon reads them (redesign area 3b): the zone the daemon reads them in, UTC where none is
/// set (`asZone(settings.timezone) ?? UTC`, boardNight.ts).
fn night_of(settings: &SettingsRead) -> Option<NightHours> {
    let hours = settings.night_hours.as_ref()?;
    Some(NightHours {
        on: hours.on,
        from: hours.from.clone(),
        to: hours.to.clone(),
        defer: hours.questions == "defer",
        asleep_since: hours.asleep_since.map(|at| at as f64),
        timezone: settings
            .timezone
            .clone()
            .filter(|zone| !zone.trim().is_empty())
            .unwrap_or_else(|| "UTC".to_owned()),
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
    fn the_moon_reads_the_hours_in_the_sandboxs_zone_or_utc() {
        let read = |json: serde_json::Value| night_of(&serde_json::from_value(json).unwrap());
        let hours = serde_json::json!({ "on": false, "from": "23:00", "to": "07:00", "questions": "defer", "asleepSince": 1765700000000_u64 });
        let night =
            read(serde_json::json!({ "timezone": "Europe/Warsaw", "nightHours": hours })).unwrap();
        assert_eq!(
            (night.defer, night.asleep_since, night.timezone.as_str()),
            (true, Some(1_765_700_000_000.0), "Europe/Warsaw")
        );
        assert_eq!(
            read(serde_json::json!({ "timezone": "", "nightHours": hours }))
                .unwrap()
                .timezone,
            "UTC"
        );
        // A daemon from before night hours: no moon.
        assert_eq!(read(serde_json::json!({ "timezone": "UTC" })), None);
    }

    #[test]
    fn a_workspace_file_or_ref_makes_the_changes_stale_and_state_files_their_own_reads() {
        let paths =
            |list: &[&str]| for_paths(&list.iter().map(|p| (*p).to_owned()).collect::<Vec<_>>());
        assert_eq!(paths(&["src/a.ts"]), reads::CHANGES);
        assert_eq!(paths(&[".intentic/records/turns/x.json"]), 0);
        assert_eq!(
            paths(&[".intentic/config/settings.json"]),
            reads::CHANGES | reads::SETTINGS
        );
        assert_ne!(
            paths(&[".intentic/config/capabilities.json"]) & reads::EXTENSIONS,
            0
        );
        assert_ne!(paths(&[]) & reads::CHANGES, 0);
        let domains =
            |list: &[&str]| for_domains(&list.iter().map(|d| (*d).to_owned()).collect::<Vec<_>>());
        assert_eq!(domains(&["messages", "ports"]), reads::MESSAGES);
        assert_eq!(domains(&["hosts"]), reads::HOSTS | reads::SYNC);
        assert_eq!(domains(&["approvals"]), reads::HELD);
    }

    #[test]
    fn the_bar_counts_what_this_reader_is_shown() {
        let mut tally = Tally {
            tier: Some(MemberTier::Writer),
            kept: Kept {
                attention: 3,
                held: 2,
                workspace: Some(6),
                messages: Some(2),
                run_shown: true,
                panels_running: true,
                needs: Needs {
                    away: 1,
                    rebuild: true,
                    ..Needs::default()
                },
                live: Some(2),
                night: Some(NightHours {
                    on: true,
                    from: "23:00".to_owned(),
                    to: "07:00".to_owned(),
                    defer: false,
                    asleep_since: None,
                    timezone: "Europe/Warsaw".to_owned(),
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
                more: 2,
                needs: vec![NeedsRow {
                    kind: NeedsKind::Rebuild,
                    count: 0,
                    subject: None,
                    since: None,
                    bytes: None,
                }],
                // A writer is shown no Devices and may not change the night hours.
                live: None,
                night: None,
            }
        );
        tally.tier = Some(MemberTier::Owner);
        let owner = tally.counts();
        assert_eq!(owner.agents, 5);
        assert_eq!(owner.live, Some(2));
        assert_eq!(
            owner.night.map(|night| night.timezone),
            Some("Europe/Warsaw".to_owned())
        );
        // A daemon that serves no threads has no Messages tile; a guest has none, and no "Needs you".
        tally.threads = Some(false);
        assert_eq!(tally.counts().messages, None);
        tally.threads = Some(true);
        tally.tier = Some(MemberTier::Guest);
        let guest = tally.counts();
        assert_eq!((guest.messages, guest.more), (None, 0));
    }
}
