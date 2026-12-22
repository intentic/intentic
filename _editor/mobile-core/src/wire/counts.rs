//! What the bottom bar's tiles and the "Needs you" list count, read from the open sandbox's daemon (the web's
//! `sectionTiles.ts`, `messagesView.ts`, `runLanes.ts`, `sandboxAttention.ts`).

use super::endpoint::{Endpoint, query};
use super::lenient::{Millis, open_enum};
use serde::{Deserialize, Serialize};

/// The conversations with contacts: [`S2sThreads`]. A guest is shown none.
pub const THREADS: Endpoint = Endpoint::get("/s2s/threads");
/// What contacts asked this sandbox to do: [`S2sTasks`].
pub const TASKS: Endpoint = Endpoint::get("/s2s/tasks");
/// Each repository's operator panel and dev server: [`Panels`].
pub const PANELS: Endpoint = Endpoint::get("/panels");
/// What can run where, and the computers that could run it: [`RunTargets`].
pub const RUN_TARGETS: Endpoint = Endpoint::get("/runs/targets");
/// What one computer runs, [`runs_query`] naming it: [`DeviceRuns`].
pub const RUNS_ACTIVE: Endpoint = Endpoint::get("/runs/active");
/// The history volume's free space: [`DiskPressure`]. Maintainers only.
pub const DISK: Endpoint = Endpoint::get("/system/disk-pressure");
/// The owner's computers: [`Hosts`].
pub const HOSTS: Endpoint = Endpoint::get("/system/hosts");
/// The desktop sync's machines: [`SyncStatus`].
pub const SYNC: Endpoint = Endpoint::get("/system/sync");
/// Whether each repository's work is on its remote: [`Backup`].
pub const BACKUP: Endpoint = Endpoint::get("/git/backup");
/// The sandbox's image recipe and what runs: [`Environment`].
pub const ENVIRONMENT: Endpoint = Endpoint::get("/environment");
/// Installed extensions and those waiting for approval: [`Extensions`].
pub const EXTENSIONS: Endpoint = Endpoint::get("/extensions");
/// People asking for access: [`AccessRequests`]. The owner's alone.
pub const ACCESS_REQUESTS: Endpoint = Endpoint::get("/members/requests");
/// The board's Attention lane, counted for the reader: [`AgentsAttention`].
pub const ATTENTION_MINE: Endpoint = Endpoint::get("/agents/attention/mine");
/// The sandbox's settings, of which [`SettingsRead`] reads the GPU pause and the night hours.
pub const SETTINGS: Endpoint = Endpoint::get("/settings");
/// The settings written back whole, as the web's `useSandboxSettings` patch writes them: the board's moon (redesign
/// area 3b). A maintainer's.
pub const SETTINGS_SET: Endpoint = Endpoint::post("/settings");

/// [`RUNS_ACTIVE`]'s query (`DeviceRunsQuerySchema`): `?device=<id>`.
pub fn runs_query(device: &str) -> String {
    query(&[("device", Some(device.to_owned()))])
}

/// `S2sThreadsListSchema`, of which the app reads what waits unread and the contact requests.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct S2sThreads {
    pub threads: Vec<S2sThread>,
    /// Contact requests waiting on a person here.
    #[serde(default)]
    pub requests: u32,
}

impl S2sThreads {
    /// Threads with something unread in them, not the messages (`unreadThreads`, messagesView.ts).
    pub fn unread_threads(&self) -> u32 {
        self.threads
            .iter()
            .filter(|thread| thread.unread > 0)
            .count() as u32
    }

    /// Contact requests waiting on a person here.
    pub fn requests(&self) -> u32 {
        self.requests
    }

    /// The Messages tile's badge: unread threads, contact requests and contacts' tasks held for an Allow
    /// (`messagesBadge`, messagesView.ts).
    pub fn waiting(&self, tasks: Option<&S2sTasks>) -> u32 {
        let held = tasks.map_or(0, |tasks| {
            tasks
                .tasks
                .iter()
                .filter(|task| task.state == S2sTaskState::Held)
                .count() as u32
        });
        self.unread_threads() + self.requests + held
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct S2sThread {
    pub id: String,
    pub contact: String,
    pub contact_name: String,
    /// The sandbox as itself, or one person's route.
    pub scope: serde_json::Value,
    /// The newest message's preview.
    pub last: serde_json::Value,
    /// Messages in it not read yet.
    pub unread: u32,
    pub messages: u32,
    pub undelivered: u32,
}

/// `S2sContactTasksSchema`, of which the app reads each task's state.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct S2sTasks {
    pub tasks: Vec<S2sTask>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct S2sTask {
    pub contact: String,
    pub contact_name: String,
    pub request_id: String,
    pub conversation_id: String,
    pub state: S2sTaskState,
    pub asked_at: Millis,
    pub updated_at: Millis,
}

open_enum! {
    pub enum S2sTaskState {
        /// Waiting for the owner's Allow.
        Held = "held",
        Running = "running",
        Finished = "finished",
        Failed = "failed",
        Declined = "declined",
        Stopped = "stopped",
    }
}

/// `PanelsListSchema`, of which the app reads whether a repository's program runs.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct Panels {
    pub panels: Vec<Panel>,
}

impl Panels {
    /// Whether any repository's program runs here (the Apps tile's running mark).
    pub fn running(&self) -> bool {
        self.panels.iter().any(|panel| panel.running)
    }

    /// No repository has a panel: the web shows no Apps tile then.
    pub fn is_empty(&self) -> bool {
        self.panels.is_empty()
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Panel {
    pub repo: String,
    pub has_panel: bool,
    /// Its program runs.
    pub running: bool,
    pub installed: bool,
    pub healthy: bool,
    pub servers: Vec<serde_json::Value>,
    pub directory_ui: bool,
    pub monorepo: bool,
    pub tests: bool,
    pub user_stories: bool,
    pub docs: bool,
}

/// `RunTargetsListSchema`, of which the app reads the computers.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct RunTargets {
    /// Each repository's targets, unread here.
    pub repos: Vec<serde_json::Value>,
    pub devices: Vec<RunDevice>,
}

impl RunTargets {
    /// The computers worth asking what they run: online, with the programs switch on (`useRunLanes.ts`).
    pub fn devices_to_ask(&self) -> Vec<String> {
        self.devices
            .iter()
            .filter(|device| device.online && device.programs)
            .map(|device| device.id.clone())
            .collect()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RunDevice {
    pub id: String,
    pub online: bool,
    /// It runs programs at all.
    pub programs: bool,
    pub allowed: bool,
}

/// `DeviceRunsSchema`: what one computer runs.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct DeviceRuns {
    pub runs: Vec<DeviceRun>,
    /// Terminals still open, unread here.
    pub terminals: Vec<serde_json::Value>,
}

impl DeviceRuns {
    /// Whether anything runs on it: a run `running`, or `unknown` while the computer cannot say (`up`, runLanes.ts).
    pub fn up(&self) -> bool {
        self.runs
            .iter()
            .any(|run| matches!(run.state, RunState::Running | RunState::Unknown))
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceRun {
    pub device: String,
    pub id: String,
    pub name: String,
    pub state: RunState,
    /// Its last line of output.
    pub said: String,
    /// ISO 8601.
    pub started_at: String,
    pub ports: Vec<u16>,
}

open_enum! {
    pub enum RunState {
        Running = "running",
        Ended = "ended",
        Unknown = "unknown",
    }
}

/// `DiskPressureSchema`: the history volume's free space as the daemon's watch last read it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskPressure {
    pub level: DiskLevel,
    pub free_bytes: f64,
    pub total_bytes: f64,
    pub measured_at: Millis,
    /// The last storage scan's biggest categories, unread here.
    pub using: Vec<serde_json::Value>,
}

impl DiskPressure {
    /// Under 10% free, which is worth telling the owner; between 10% and 15% the daemon makes room by itself
    /// (`diskPressing`, diskPressureView.ts).
    pub fn pressing(&self) -> bool {
        matches!(self.level, DiskLevel::Low | DiskLevel::Critical)
    }

    /// The percent still free, rounded down (`freePercent`, diskPressureView.ts; redesign area 3).
    pub fn free_percent(&self) -> u32 {
        if self.total_bytes <= 0.0 {
            0
        } else {
            (self.free_bytes / self.total_bytes * 100.0).floor() as u32
        }
    }
}

open_enum! {
    pub enum DiskLevel {
        Ok = "ok",
        /// Making room by itself.
        Reaping = "reaping",
        Low = "low",
        Critical = "critical",
    }
}

/// `HostsListSchema`, of which the app reads which computers are away.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct Hosts {
    pub hosts: Vec<Host>,
}

impl Hosts {
    /// The computers the daemon told the owner are gone, one "Needs you" row each (`useAwayComputers`, useDevices.ts).
    pub fn away(&self) -> u32 {
        self.hosts.iter().filter(|host| host.away.is_some()).count() as u32
    }

    /// How many computers answer (redesign area 3b): `machinePresence` (`schemas/hosts.ts`) is `online`, their native
    /// side answering, or, for one seen only through a distro, any side. More's Devices row says it.
    pub fn live(&self) -> u32 {
        self.hosts.iter().filter(|host| host.answers()).count() as u32
    }

    /// Each away computer and when it last connected (`HostAwaySchema.since`), for its row's words (redesign area 3).
    pub fn away_since(&self) -> Vec<(String, Option<f64>)> {
        self.hosts
            .iter()
            .filter_map(|host| {
                let away = host.away.as_ref()?;
                Some((
                    host.id.clone(),
                    away.get("since").and_then(serde_json::Value::as_f64),
                ))
            })
            .collect()
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Host {
    pub id: String,
    pub platform: String,
    /// Its environments (the computer, its WSL distros): read for whether each answers.
    pub environments: Vec<serde_json::Value>,
    pub online: bool,
    /// Since when it is gone, and why; read for its presence.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub away: Option<serde_json::Value>,
}

impl Host {
    /// Its native side answers, or it has none and another side does (`machinePresence` reads `online`).
    fn answers(&self) -> bool {
        fn side(environment: &serde_json::Value) -> (Option<&str>, bool) {
            (
                environment.get("key").and_then(serde_json::Value::as_str),
                environment
                    .get("online")
                    .and_then(serde_json::Value::as_bool)
                    .unwrap_or(false),
            )
        }
        match self
            .environments
            .iter()
            .map(side)
            .find(|(key, _)| *key == Some(NATIVE))
        {
            Some((_, online)) => online,
            None => self.environments.iter().map(side).any(|(_, online)| online),
        }
    }
}

/// The environment named after the computer itself (`HOST_NATIVE_ENVIRONMENT`).
const NATIVE: &str = "native";

/// `SyncStatusSchema`, of which the app reads whether each machine's sync watcher runs.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct SyncStatus {
    pub enrolled: bool,
    /// Absent when no machine reported.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub machines: Option<Vec<SyncMachine>>,
}

impl SyncStatus {
    /// Whether a machine's sync watcher has stopped (`stoppedOn`, useDevices.ts).
    pub fn stopped(&self) -> bool {
        self.machines
            .iter()
            .flatten()
            .any(|machine| !machine.agent.running)
    }

    /// The machines whose sync watcher stopped, by hostname (`stoppedOn`; redesign area 3).
    pub fn stopped_on(&self) -> Vec<String> {
        self.machines
            .iter()
            .flatten()
            .filter(|machine| !machine.agent.running)
            .map(|machine| machine.hostname.clone())
            .collect()
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncMachine {
    pub hostname: String,
    pub os: String,
    pub pairings: Vec<serde_json::Value>,
    pub ports: Vec<serde_json::Value>,
    pub agent: SyncAgent,
    pub captured_at: Millis,
}

/// The machine's sync watcher.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncAgent {
    pub running: bool,
}

/// `BackupStatusSchema` (`git-backup.contract.ts`), of which the app reads the repositories a problem stopped.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct Backup {
    /// Whether the sandbox backs up by itself.
    pub automatic: bool,
    pub repos: Vec<RepoBackup>,
}

impl Backup {
    /// Repositories whose work did not reach the remote because something stopped it (`problemRepos`, backupWords.ts).
    pub fn problems(&self) -> u32 {
        self.repos
            .iter()
            .filter(|repo| repo.state == BackupState::Problem && repo.problem.is_some())
            .count() as u32
    }

    /// Those repositories by name, for their rows (redesign area 3).
    pub fn problem_repos(&self) -> Vec<String> {
        self.repos
            .iter()
            .filter(|repo| repo.state == BackupState::Problem && repo.problem.is_some())
            .map(|repo| repo.repo.clone())
            .collect()
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RepoBackup {
    pub repo: String,
    pub state: BackupState,
    pub ahead: u64,
    pub behind: u64,
    /// `branch` or `pull-request`, unread here.
    pub destination: String,
    /// What stopped it; read for its presence.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub problem: Option<serde_json::Value>,
}

open_enum! {
    pub enum BackupState {
        BackedUp = "backed-up",
        Waiting = "waiting",
        Sending = "sending",
        /// It did not go, and `problem` says why.
        Problem = "problem",
        NoRemote = "no-remote",
        NotPublished = "not-published",
        Manual = "manual",
    }
}

/// `EnvironmentSchema`, of which the app reads whether the image waits for a rebuild or a proposal for review.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Environment {
    /// What an agent proposed for the image's custom section.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proposal: Option<EnvironmentFile>,
    /// The custom section the owner approved.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom: Option<EnvironmentFile>,
    /// The overlay a rebuild builds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub approved: Option<EnvironmentFile>,
    /// The overlay the running container was built from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub applied_hash: Option<String>,
}

impl Environment {
    /// The approved overlay is not the one the container runs, so a rebuild is waiting (`rebuildPending`,
    /// useEnvironment.ts).
    pub fn rebuild_needed(&self) -> bool {
        self.approved
            .as_ref()
            .is_some_and(|approved| approved.hash != self.applied_hash.as_deref().unwrap_or(""))
    }

    /// A proposal awaits review: present, and not the custom section already approved (useEnvironment.ts).
    pub fn proposed(&self) -> bool {
        self.proposal.as_ref().is_some_and(|proposal| {
            self.custom
                .as_ref()
                .is_none_or(|custom| custom.hash != proposal.hash)
        })
    }
}

/// One of the image's files, by its content and hash.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EnvironmentFile {
    pub content: String,
    pub hash: String,
}

/// `ExtensionsListSchema`, of which the app counts the workspace extensions waiting for approval.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Extensions {
    /// Installed ones, unread here.
    pub extensions: Vec<serde_json::Value>,
    /// Folders that hold no readable extension, unread here.
    pub invalid: Vec<serde_json::Value>,
    /// Workspace extensions waiting for the owner's approval of their powers.
    pub pending: Vec<serde_json::Value>,
    /// How extensions update when they have no answer of their own, unread here. A daemon older than the field leaves it
    /// out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub update_defaults: Option<serde_json::Value>,
}

impl Extensions {
    /// Workspace extensions waiting for approval (`pending`, useExtensions.ts).
    pub fn waiting(&self) -> u32 {
        self.pending.len() as u32
    }
}

/// `AccessRequestsSchema`: people refused somewhere, asking the owner for more.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct AccessRequests {
    pub requests: Vec<serde_json::Value>,
}

impl AccessRequests {
    /// People waiting on the owner's answer (`useAccessRequests`, sandboxAttention.ts).
    pub fn count(&self) -> u32 {
        self.requests.len() as u32
    }
}

/// `AgentsAttentionSchema`: the board's Attention lane, counted for the reader.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentsAttention {
    /// The cards the Attention lane draws, plus automations waiting for a yes.
    pub needs_you: u32,
    /// Conversations working now.
    pub working: u32,
}

/// The parts of `ServedSettingsSchema` the app reads: whether GPU work is paused, and the night hours on the sandbox's
/// clock (redesign area 3b). Read leniently (every other setting ignored), since a phone needs a few answers out of a
/// hundred fields.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsRead {
    #[serde(default)]
    pub gpu: GpuSettings,
    /// Absent from a daemon from before night hours.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub night_hours: Option<NightHoursRead>,
    /// The IANA zone the hours are meant in; empty or absent means the container's clock, UTC.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timezone: Option<String>,
}

impl SettingsRead {
    /// The daemon paused GPU work after the computer reported a GPU reset (`gpuPausedItems`, sandboxAttention.ts).
    pub fn gpu_paused(&self) -> bool {
        self.gpu.paused_for.is_some()
    }
}

/// `NightHoursSchema` (`schemas/night-hours.ts`): the hours the owner sleeps, and a night begun by hand.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NightHoursRead {
    /// The night comes by itself every day at these hours, and when nobody has been at the editor for 30 minutes.
    /// `daily` since 2026-12-20; a daemon from before says `on`.
    #[serde(rename = "daily", alias = "on")]
    pub on: bool,
    /// `HH:MM` on the sandbox's clock.
    pub from: String,
    pub to: String,
    /// `decide` or `defer`: what a question asked at night gets.
    pub questions: String,
    /// A night begun by hand, epoch milliseconds: night from then until the next `to`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asleep_since: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuSettings {
    /// Why GPU work is paused, in words; absent while it is not.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paused_for: Option<String>,
}
