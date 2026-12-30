use serde::{Deserialize, Serialize};

/// A phase of a setup, in the words a step names it by. Every window's own words for a phase are keyed by these.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export_to = "ic-event-types.ts"))]
#[serde(rename_all = "kebab-case")]
pub enum SetupPhase {
    FetchingIc,
    CheckingDocker,
    InstallingDocker,
    Preflight,
    ClaimingCode,
    PullingImage,
    BuildingEnvironment,
    CreatingTunnel,
    StartingSandbox,
    WaitingHealth,
    DesktopSync,
    Verifying,
    ConnectingMachine,
}

impl SetupPhase {
    pub fn id(self) -> &'static str {
        match self {
            SetupPhase::FetchingIc => "fetching-ic",
            SetupPhase::CheckingDocker => "checking-docker",
            SetupPhase::InstallingDocker => "installing-docker",
            SetupPhase::Preflight => "preflight",
            SetupPhase::ClaimingCode => "claiming-code",
            SetupPhase::PullingImage => "pulling-image",
            SetupPhase::BuildingEnvironment => "building-environment",
            SetupPhase::CreatingTunnel => "creating-tunnel",
            SetupPhase::StartingSandbox => "starting-sandbox",
            SetupPhase::WaitingHealth => "waiting-health",
            SetupPhase::DesktopSync => "desktop-sync",
            SetupPhase::Verifying => "verifying",
            SetupPhase::ConnectingMachine => "connecting-machine",
        }
    }
}

/// A step of the plan and roughly how long it takes on a normal machine, in seconds. Only ever compared, never shown.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SetupStep {
    pub phase: SetupPhase,
    pub weight: u32,
}

/// What decides which steps a setup has.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct SetupInput {
    /// Windows fetches `ic` before it checks Docker, since that check needs it.
    pub windows: bool,
    /// Docker is already up, so nothing has to be installed first.
    pub docker_ready: bool,
    /// This setup also starts a folder's sync.
    pub syncing: bool,
    /// The image is on this machine, so the pull brings at most a release's new layers. Unknown reads as absent: the
    /// pull's share then waits on the bar for a download that may never come, the honest side to be wrong on.
    pub image_ready: bool,
}

/// A SETUP, IN THE ORDER IT RUNS: the one place its phases and weights are written. `ic` draws its own checklist from the
/// part that is its own, the desktop app its folder card, and every TypeScript window the table this crate's tests write.
pub fn setup_plan(input: SetupInput) -> Vec<SetupStep> {
    use SetupPhase::*;
    let step = |phase, weight| SetupStep { phase, weight };
    let fetch = step(FetchingIc, 15);
    let check = step(CheckingDocker, if input.windows { 12 } else { 5 });
    // Can dominate the whole install (download, installer, maybe WSL2); weighted heavily so the bar doesn't stall.
    let install = step(InstallingDocker, if input.windows { 600 } else { 420 });
    let mut steps = if input.windows {
        vec![fetch, check, install]
    } else {
        vec![check, install, fetch]
    };
    if input.docker_ready {
        steps.retain(|step| step.phase != InstallingDocker);
    }
    steps.extend([
        step(Preflight, 10),
        step(ClaimingCode, 5),
        // The image is ~2.2 GB compressed in 118 layers, which most connections take well over 4 minutes to fetch, so 240
        // is not how long the pull takes: it is the pull's share of the bar, and the estimate's last resort. The bar is
        // drawn from ic's byte readings or docker's layers whenever there are any, and the estimate from the throughput
        // measured over the last minute; only with neither does the weight time the step, and then the bar creeps on
        // towards its cap rather than stopping at it. An image already here is a docker answer away, and weighted so: at
        // 240 it held half the bar for a step that takes none.
        step(PullingImage, if input.image_ready { 2 } else { 240 }),
        step(StartingSandbox, 25),
        step(WaitingHealth, 40),
    ]);
    // The folder's sync starts as soon as the daemon answers, ahead of the public address's checks, so its first copy
    // runs while they wait on the edge (ic's connect.blood, 2026-10-21). Weights from the step timings the funnel heard
    // (`desktop_install_step`, 10-09 to 10-21): folder sync 46 s, verifying 8 s, connecting the device 13 s at the median.
    if input.syncing {
        steps.push(step(DesktopSync, 46));
    }
    steps.extend([
        step(Verifying, 8),
        // The machine agent's ~100 MB download, when this computer has none, falls in the first of the two agent steps:
        // folder sync when there is one, else this one, sized against pulling-image so the bar doesn't stall near 99%.
        step(ConnectingMachine, if input.syncing { 13 } else { 75 }),
    ]);
    steps
}
