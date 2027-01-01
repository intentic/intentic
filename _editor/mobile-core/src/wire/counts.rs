//! What the bottom bar's tiles count, read from the open sandbox's daemon (the web's `sectionTiles.ts`,
//! `contactsView.ts`, `runLanes.ts`), and the "Needs you" list as the daemon judged it.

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
/// What needs the reader, worst first: [`NeedsYou`]. A guest is refused.
pub const NEEDS_YOU: Endpoint = Endpoint::get("/system/needs-you");
/// The owner's computers: [`Hosts`].
pub const HOSTS: Endpoint = Endpoint::get("/system/hosts");
/// The board's Attention lane, counted for the reader: [`AgentsAttention`].
pub const ATTENTION_MINE: Endpoint = Endpoint::get("/agents/attention/mine");
/// The sandbox's settings, of which [`SettingsRead`] reads what agents do while the owner is away.
pub const SETTINGS: Endpoint = Endpoint::get("/settings");
/// Some of the settings changed and the rest left as they stand, each one sent whole: the board's moon (redesign area
/// 3b). A maintainer's.
pub const SETTINGS_PATCH: Endpoint = Endpoint::post("/settings/patch");
/// [`AudienceRead`]: how the sandbox runs, which picks the words for everyone on it. Open to every member, unlike the
/// settings themselves.
pub const AUDIENCE: Endpoint = Endpoint::get("/settings/audience");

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
    /// Threads with something unread in them, not the messages (`unreadThreads`, contactsView.ts).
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
    /// (`messagesBadge`, contactsView.ts).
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

/// `NeedsYouSchema`: what the sandbox needs from the reader, worst first, as the daemon judged it
/// (`models/needs-you/needs-rule.ts`).
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct NeedsYou {
    pub rows: Vec<NeedsYouRow>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NeedsYouRow {
    /// Whether somebody has to do something about it; false is only worth knowing.
    pub owed: bool,
    #[serde(flatten)]
    pub what: NeedsYouWhat,
}

/// One row by its `kind`, with the parts its sentence names.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum NeedsYouWhat {
    /// The history volume is under 10% free.
    Disk {
        pressure: DiskPressure,
    },
    Gpu,
    /// A computer of the owner's is gone, since when, and what it said as it went.
    Away {
        device: String,
        since: Millis,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        left: Option<HostLeft>,
    },
    CiDisk {
        device: String,
        trouble: CiDiskTrouble,
    },
    /// This sandbox's own backups on the computer that runs it; with no copy outside it, the repositories git does not have
    /// either, `root` being the workspace.
    #[serde(rename_all = "camelCase")]
    HostBackup {
        device: String,
        trouble: BackupTrouble,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        not_on_git: Vec<String>,
    },
    Backup {
        repo: RepoBackup,
    },
    NoAccount,
    Rebuild,
    Apply,
    Building,
    Proposal,
    MovedExtension {
        reason: String,
    },
    Extensions {
        count: u32,
    },
    Sync {
        devices: Vec<String>,
    },
    NoCopy,
    NoRemote,
    Ports {
        count: u32,
    },
    Update {
        /// Already downloaded: a restart away.
        staged: bool,
    },
    Access {
        count: u32,
    },
    Unread {
        count: u32,
    },
    Contacts {
        count: u32,
    },
    /// A row this build has no words for.
    #[serde(other)]
    Other,
}

/// `DiskPressureSchema`: the history volume's free space as the daemon's watch last read it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskPressure {
    pub level: String,
    pub free_bytes: f64,
    pub total_bytes: f64,
    pub measured_at: Millis,
    /// The last storage scan's biggest categories, unread here.
    pub using: Vec<serde_json::Value>,
}

impl DiskPressure {
    /// The percent still free, rounded down (`freePercent`, sandboxAttention.ts; redesign area 3).
    pub fn free_percent(&self) -> u32 {
        if self.total_bytes <= 0.0 {
            0
        } else {
            (self.free_bytes / self.total_bytes * 100.0).floor() as u32
        }
    }
}

/// `HostLeftSchema`: what a computer said as it went.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HostLeft {
    /// The agent itself was uninstalled, or its link to this sandbox removed.
    pub removing: Removing,
    pub reason: String,
}

open_enum! {
    pub enum Removing {
        Agent = "agent",
        Link = "link",
    }
}

/// `CiDiskTroubleSchema`: a computer whose CI disk nothing keeps, or that cannot be kept.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CiDiskTrouble {
    pub kind: CiDiskKind,
    pub since: Millis,
    pub drive: String,
    pub free_bytes: f64,
    pub total_bytes: f64,
}

open_enum! {
    pub enum CiDiskKind {
        /// Nothing keeps it.
        Unkept = "unkept",
        /// Its upkeep stopped reporting.
        Stopped = "stopped",
        /// Its upkeep runs and fails.
        Failing = "failing",
        /// Upkeep ran and the drive is still short.
        Short = "short",
        /// The runners are held down for the disk.
        Held = "held",
    }
}

/// `BackupTroubleSchema`: what is wrong with the backups a computer keeps of this sandbox, the worst alone.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BackupTrouble {
    pub kind: BackupTroubleKind,
    pub since: Millis,
    /// The copy outside the computer is the damaged one, rather than the one on it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outside: Option<bool>,
    /// Why the newest is doubted: `smaller`, `no-workspace`, `partial`, or a word this build does not know.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub doubt: Option<String>,
    /// In the computer's own words: what the check or the test found, or why the last copy did not go.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub said: Option<String>,
}

open_enum! {
    pub enum BackupTroubleKind {
        /// Nobody has said where a copy outside the computer goes.
        OutsideNone = "outsideNone",
        /// The newest copy outside is over a week old, or none ever arrived.
        OutsideOld = "outsideOld",
        /// The newest backup is over a week old.
        Old = "old",
        /// The newest holds far less than the one before it.
        Doubted = "doubted",
        /// A sample of the newest did not restore.
        RestoreFailed = "restoreFailed",
        /// A part of the backups did not read back.
        Damaged = "damaged",
    }
}

/// `RepoBackupSchema`: a repository whose saved work did not reach its remote.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RepoBackup {
    pub repo: String,
    pub state: String,
    pub ahead: u64,
    pub behind: u64,
    /// `branch` or `pull-request`, unread here.
    pub destination: String,
    /// What stopped it, unread here.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub problem: Option<serde_json::Value>,
}

/// `HostsListSchema`, of which the app reads which computers answer.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct Hosts {
    pub hosts: Vec<Host>,
}

impl Hosts {
    /// How many computers answer (redesign area 3b): `machinePresence` (`schemas/hosts.ts`) is `online`, their native
    /// side answering, or, for one seen only through a distro, any side. More's Devices row says it.
    pub fn live(&self) -> u32 {
        self.hosts.iter().filter(|host| host.answers()).count() as u32
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Host {
    pub id: String,
    pub platform: String,
    /// Its environments (the computer, its WSL distros): read for whether each answers.
    pub environments: Vec<serde_json::Value>,
    pub online: bool,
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

/// `AgentsAttentionSchema`: the board's Attention lane, counted for the reader.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentsAttention {
    /// The cards the Attention lane draws, plus automations waiting for a yes.
    pub needs_you: u32,
    /// Conversations working now.
    pub working: u32,
}

/// `MemberAudienceSchema`, of which the app reads how the sandbox runs.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct AudienceRead {
    /// `hands-on` or `hands-off`; absent from a daemon from before the mode, which runs hands-on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
}

impl AudienceRead {
    /// The web's `audienceOfMode`: a hands-off sandbox speaks plain words to everyone on it, any other git's own.
    pub fn hands_off(&self) -> bool {
        self.mode.as_deref() == Some("hands-off")
    }
}

/// The part of `ServedSettingsSchema` the app reads: what agents do while the owner is away (redesign area 3b). Read
/// leniently (every other setting ignored), since a phone needs a few answers out of a hundred fields.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsRead {
    /// Absent from a daemon from before 2026-12-22, which kept night hours instead: the board then has no moon.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub when_away: Option<WhenAwayRead>,
}

/// `WhenAwaySchema` (`schemas/when-away.ts`): whether agents carry on by themselves once nobody has been at the editor
/// for a while, and the owner having said they are leaving.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WhenAwayRead {
    pub carry_on: bool,
    /// How many minutes nobody has to have been at the editor.
    pub after_minutes: u32,
    /// `decide` or `defer`: what a question asked then gets.
    pub questions: String,
    /// When the owner said they were leaving, epoch milliseconds; taken out once somebody is back at the editor.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub left_at: Option<u64>,
}
