use intentic_ic_client::SetupPhase;
use serde::Serialize;

use crate::docker;

/* THE PREFLIGHT/DOCTOR CHECK ENGINE — every prerequisite verified, every failure reported at once. */

pub enum Outcome {
    Pass,
    /// Degraded but workable — named so the user is not surprised later, never fails the run.
    Warn {
        problem: String,
    },
    /// A prerequisite is broken. `remedy` names what to do about it, in the user's terms.
    Fail {
        problem: String,
        remedy: String,
    },
    /// The probe cannot run here (platform limits, a value not known yet). Never fails the run.
    Skip {
        why: String,
    },
}

pub struct Finding {
    pub name: &'static str,
    pub outcome: Outcome,
}

impl Finding {
    pub fn failed(&self) -> bool {
        matches!(self.outcome, Outcome::Fail { .. })
    }
}

/// A named check whose body probes and classifies. Boxed so a list can mix closures.
pub struct Check {
    pub name: &'static str,
    pub probe: Box<dyn FnOnce() -> Outcome>,
}

impl Check {
    pub fn new(name: &'static str, probe: impl FnOnce() -> Outcome + 'static) -> Self {
        Check {
            name,
            probe: Box::new(probe),
        }
    }
}

/// One finding as a report row — shared by the preflight runner and the doctor's chain so every diagnosis
/// in this binary reads the same. A failing row deliberately carries no detail: the composed summary that
/// ends the run names every failure WITH its fix, and saying it twice buries the copy that is actionable.
pub fn print_row(finding: &Finding) {
    match &finding.outcome {
        Outcome::Pass => crate::ui::row(crate::ui::RowOutcome::Pass, finding.name, ""),
        Outcome::Warn { problem } => {
            crate::ui::row(crate::ui::RowOutcome::Warn, finding.name, problem)
        }
        Outcome::Fail { .. } => crate::ui::row(crate::ui::RowOutcome::Fail, finding.name, ""),
        Outcome::Skip { why } => crate::ui::row(crate::ui::RowOutcome::Skip, finding.name, why),
    }
}

/// Run every check in order, printing each verdict as it lands — the user watches the diagnosis happen
/// rather than staring at a silent pause. Returns ALL findings; nothing short-circuits.
///
/// `phase` names the run for anything counting steps (util::step); the rows under it are that step's detail.
pub fn run(phase: SetupPhase, header: &str, checks: Vec<Check>) -> Vec<Finding> {
    crate::util::step(phase, header);
    let mut findings = Vec::with_capacity(checks.len());
    for check in checks {
        let finding = Finding {
            name: check.name,
            outcome: (check.probe)(),
        };
        print_row(&finding);
        findings.push(finding);
    }
    findings
}

/// The composed all-failures report — what the flow bails with, so the terminal shows every problem and its
/// fix in one block. None when nothing failed. Pure over findings, tested below.
pub fn failure_summary(findings: &[Finding]) -> Option<String> {
    let failures: Vec<&Finding> = findings.iter().filter(|finding| finding.failed()).collect();
    if failures.is_empty() {
        return None;
    }
    let count = if failures.len() == 1 {
        "1 problem".to_string()
    } else {
        format!("{} problems", failures.len())
    };
    Some(compose(&failures, &count))
}

fn compose(failures: &[&Finding], count: &str) -> String {
    let mut text = format!("found {count} — fix them and re-run the same command:\n");
    for (index, finding) in failures.iter().enumerate() {
        if let Outcome::Fail { problem, remedy } = &finding.outcome {
            text.push_str(&format!(
                "\n  {}. {}\n     problem: {problem}\n     fix:     {remedy}\n",
                index + 1,
                finding.name
            ));
        }
    }
    text
}

/// A failure in the shape the platform's /setup/report stores — what the setup wizard renders when the
/// terminal is no longer in front of the user. Warns ride along too: a degraded setup is worth a sentence
/// on the wizard, with an empty remedy marking it non-fatal.
#[derive(Serialize)]
pub struct WireFailure {
    pub check: String,
    pub problem: String,
    pub remedy: String,
}

pub fn wire_failures(findings: &[Finding]) -> Vec<WireFailure> {
    findings
        .iter()
        .filter_map(|finding| match &finding.outcome {
            Outcome::Fail { problem, remedy } => Some(WireFailure {
                check: finding.name.to_string(),
                problem: problem.clone(),
                remedy: remedy.clone(),
            }),
            _ => None,
        })
        .collect()
}

//
// Docker — the one prerequisite every flow shares.
//

/// The facts the docker probe gathers; classification over them is pure (and tested), the gathering is not.
/// This owns the diagnoses' prose for every flow — docker::require_daemon is the bail-shaped reading of the
/// same classification. Docker installs the socket root-owned with a `docker` group, so naming the group is
/// the actual fix in that state; "start Docker" would send the user to restart a daemon already up.
pub struct DockerFacts {
    pub cli_present: bool,
    pub daemon_reachable: bool,
    /// The wrong-container-platform diagnosis when reachable (Windows containers mode on Docker Desktop) —
    /// (problem, remedy), owned by docker::wrong_container_platform.
    pub platform_problem: Option<(String, String)>,
    /// Unix: the socket exists but this user cannot talk to it — the docker-group case.
    pub socket_needs_group: bool,
    /// Asked, and no answer came before the deadline: an engine that is up and stuck, which "start Docker" does
    /// not describe.
    pub daemon_silent: bool,
    pub user: String,
}

pub fn docker_outcome(facts: &DockerFacts) -> Outcome {
    if !facts.cli_present {
        return Outcome::Fail {
            problem: "docker is not installed.".to_string(),
            // Not "the connect one-liner": the device one-liner installs only the machine agent, and a person who read
            // this on a device ran that one and still had no Docker (jurek, 2026-12-09).
            remedy: "run `ic docker prepare`, which installs what Docker needs once you agree (the app's Prepare this PC runs it too), or install Docker yourself (https://docs.docker.com/get-docker/).".to_string(),
        };
    }
    if facts.daemon_reachable {
        if let Some((problem, remedy)) = &facts.platform_problem {
            return Outcome::Fail {
                problem: problem.clone(),
                remedy: remedy.clone(),
            };
        }
        return Outcome::Pass;
    }
    if facts.daemon_silent {
        return Outcome::Fail {
            problem: format!(
                "Docker's engine did not answer within {} seconds — it is running but stuck.",
                docker::ENGINE_PROBE.as_secs()
            ),
            remedy: "run ic sandbox fix, which restarts it with your consent, then re-run."
                .to_string(),
        };
    }
    if facts.socket_needs_group {
        return Outcome::Fail {
            problem: "the docker daemon is running, but this user can't talk to it.".to_string(),
            remedy: format!(
                "add yourself to the docker group (then log out and back in): sudo usermod -aG docker {} && newgrp docker — or re-run with sudo.",
                facts.user
            ),
        };
    }
    Outcome::Fail {
        problem: "the docker daemon is not running or not reachable.".to_string(),
        remedy: "start Docker, then re-run.".to_string(),
    }
}

pub fn check_docker() -> Outcome {
    // One bounded round trip answers all three questions: whether it answers, what it runs, and whether it is stuck.
    let engine = docker::engine(docker::ENGINE_PROBE);
    let facts = DockerFacts {
        cli_present: engine != docker::Engine::NoCli,
        daemon_reachable: engine.up(),
        platform_problem: match &engine {
            docker::Engine::Up(os) => docker::wrong_container_platform(Some(os)),
            _ => None,
        },
        // Docker's own word that it turned this account away: the socket's file outlives a stopped engine under systemd's
        // socket activation, and whoever is not root was told to join a group they may already be in (2026-12-24).
        socket_needs_group: cfg!(unix) && matches!(engine, docker::Engine::Denied(_)),
        daemon_silent: engine == docker::Engine::Silent,
        user: std::env::var("USER").unwrap_or_else(|_| "$USER".to_string()),
    };
    docker_outcome(&facts)
}

//
// Disk space — the image is multi-GB, and docker's "no space left" arrives minutes into the pull.
//

const DISK_FAIL_GIB: u64 = 5;
const DISK_WARN_GIB: u64 = 15;

/// Available KiB → outcome. The thresholds bracket the sandbox image (a few GB) plus working volumes:
/// under FAIL the pull itself will die; under WARN it will fit and then crowd the workspace.
pub fn disk_outcome(avail_kib: Option<u64>, mount: &str) -> Outcome {
    let Some(avail) = avail_kib else {
        return Outcome::Skip {
            why: format!("could not read free space on {mount}"),
        };
    };
    let gib = avail / (1024 * 1024);
    if gib < DISK_FAIL_GIB {
        return Outcome::Fail {
            problem: format!(
                "only {gib} GiB free on {mount} — the sandbox image alone needs more."
            ),
            remedy: "free at least 5 GiB (docker system prune reclaims old images), then re-run."
                .to_string(),
        };
    }
    if gib < DISK_WARN_GIB {
        return Outcome::Warn {
            problem: format!(
                "{gib} GiB free on {mount} — enough to install, tight for a workspace."
            ),
        };
    }
    Outcome::Pass
}

/// The Avail column of `df -Pk <path>` (POSIX -P: exactly two lines, KiB blocks, field 4). Pure, tested.
pub fn parse_df_avail(df_output: &str) -> Option<u64> {
    let data_line = df_output.lines().nth(1)?;
    data_line.split_whitespace().nth(3)?.parse().ok()
}

/// Docker's folder on Linux unless it is told otherwise, for when it is not running to be asked.
#[cfg(unix)]
const USUAL_ROOT: &str = "/var/lib/docker";

/// The folder on the disk that Docker on Linux fills, by the DockerRootDir it `reported` ("" while it does not answer)
/// and what `exists`. Docker Desktop's is a path inside its VM, whose backing file grows on the host's disk: `/`. While
/// Docker is down or still starting, its usual folder is asked before `/`, which can be a system image with no room by
/// design, as Intentic OS's is, with Docker's data on a disk of its own.
#[cfg(unix)]
pub fn docker_place(reported: &str, exists: impl Fn(&str) -> bool) -> String {
    let root = if reported.is_empty() {
        USUAL_ROOT
    } else {
        reported
    };
    if exists(root) { root } else { "/" }.to_string()
}

#[cfg(unix)]
pub fn check_disk() -> Outcome {
    // Where `docker_place` says, except inside WSL when Docker's folder is not there: that host disk is the Windows
    // drive, and `/` is the distro's own sparse virtual disk, which reports space the drive under it does not have (the
    // fleet's 680 GB on a host with 2), so the drive is what is measured there.
    let exists = |path: &str| std::path::Path::new(path).exists();
    let said = docker::ask(&["info", "-f", "{{.DockerRootDir}}"], docker::READ_LIMIT)
        .said()
        .unwrap_or_default();
    let reported = said.trim();
    let here = !reported.is_empty() && exists(reported);
    let wsl = || {
        crate::sandbox::fix::host::inside_wsl(
            &std::fs::read_to_string("/proc/version").unwrap_or_default(),
        )
    };
    let root = if !here && wsl() && exists("/mnt/c") {
        "/mnt/c".to_string()
    } else {
        docker_place(reported, exists)
    };
    disk_outcome(free_kib(&root), &root)
}

/// Available KiB under `path`, off `df -Pk`, bounded: a stuck network mount must not stall a diagnosis.
#[cfg(unix)]
pub fn free_kib(path: &str) -> Option<u64> {
    docker::run_bounded("df", &["-Pk", path], std::time::Duration::from_secs(10))
        .ok()
        .filter(|ran| ran.code == Some(0))
        .and_then(|ran| parse_df_avail(&ran.stdout))
}

/// Windows asks the drive Docker Desktop keeps its data on (the one %LOCALAPPDATA% is on, C: by default) directly,
/// through the Win32 call `ic sandbox fix` already used: no `powershell.exe` launch, so the guards that read this (a
/// prepare's "not now", how many rollback builds a swap keeps, a backup's "the disk is short") engage on Windows as
/// they do everywhere else. (2026-10-05: it answered "skip" here, and none of them ever did.) A drive that will not say
/// is still a skip.
/// (2026-11-04) Sandboxes on the intentic engine write to its own disk, not to C:: on rog the engine's disk was full
/// while C: had 316 GB free, and this read the disk as fine. So the engine's disk is asked first, whenever it is the
/// engine in use and it answers.
#[cfg(not(unix))]
pub fn check_disk() -> Outcome {
    if let Some(bytes) = crate::engine::engine_disk_available() {
        return disk_outcome(Some(bytes / 1024), "the intentic engine's disk");
    }
    let (free, drive) = windows_free_bytes();
    disk_outcome(free.map(|bytes| bytes / 1024), &drive)
}

/// Free bytes available to this user on the drive %LOCALAPPDATA% is on, and that drive's root (`C:\`).
#[cfg(windows)]
pub fn windows_free_bytes() -> (Option<u64>, String) {
    let root = std::env::var("LOCALAPPDATA")
        .ok()
        .and_then(|dir| {
            std::path::Path::new(&dir)
                .components()
                .next()
                .map(|c| c.as_os_str().to_string_lossy().to_string())
        })
        .map(|drive| format!("{drive}\\"))
        .unwrap_or_else(|| "C:\\".to_string());
    (windows_room_of(&root).map(|(available, _)| available), root)
}

/// Bytes available to this user on the drive holding `dir`, and that drive's whole size: Windows' own answer
/// (sandbox/backup_room.rs measures a backup folder's drive with it).
#[cfg(windows)]
pub fn windows_room_of(dir: &str) -> Option<(u64, u64)> {
    extern "system" {
        fn GetDiskFreeSpaceExW(
            directory: *const u16,
            available: *mut u64,
            total: *mut u64,
            free: *mut u64,
        ) -> i32;
    }
    let wide: Vec<u16> = dir.encode_utf16().chain(std::iter::once(0)).collect();
    let mut available: u64 = 0;
    let mut total: u64 = 0;
    let mut free: u64 = 0;
    // SAFETY: a NUL-terminated wide string and three out-pointers to locals, which is the whole contract.
    let ok = unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), &mut available, &mut total, &mut free) };
    (ok != 0).then_some((available, total))
}

//
// Windows — the prerequisites Docker itself has, which on no other platform are a tree.
//

/// Set by the shim that ran `ic docker prepare` and saw it pass a moment before this run (connect.ps1).
#[cfg(any(windows, test))]
pub const PREPARED: &str = "INTENTIC_PREPARED";

/// Whether the shim already examined this PC: `ic docker prepare` reads exactly the facts [`check_windows`] reads, so
/// the reading it passed on seconds ago answers for this one.
#[cfg(any(windows, test))]
pub fn just_prepared(marker: Option<&str>) -> bool {
    marker == Some("1")
}

/* `ic docker prepare` runs before this and fixes what it can, so on the ordinary path this check passes and costs a second. */
#[cfg(windows)]
pub fn check_windows() -> Outcome {
    // A second `powershell.exe` probe for facts the shim's own prepare passed on seconds ago is a second or two of
    // nothing on every setup. A run without that shim (`ic sandbox connect` typed by hand) still probes.
    if just_prepared(std::env::var(PREPARED).ok().as_deref()) {
        return Outcome::Pass;
    }
    let facts = match crate::prepare::facts::probe() {
        Ok(facts) => facts,
        // A machine that would not describe itself has not failed anything: docker_outcome above still has to
        // pass on its own, and refusing here would turn a WMI fault into "your PC is broken".
        Err(why) => return Outcome::Skip { why },
    };
    let unmet = crate::prepare::plan::requirements(&facts);
    if unmet.is_empty() {
        return Outcome::Pass;
    }
    Outcome::Fail {
        problem: unmet
            .iter()
            .map(|requirement| requirement.problem.clone())
            .collect::<Vec<String>>()
            .join(" "),
        remedy: format!(
            "{} Run ic docker prepare (or the setup one-liner) and it will do what it can.",
            unmet
                .iter()
                .map(|requirement| requirement.remedy.clone())
                .collect::<Vec<String>>()
                .join(" ")
        ),
    }
}

//
// Platform reachability — the claim, the announce, and the wizard all need this origin.
//

pub enum ProbeResult {
    Status(u16),
    Unreachable(String),
}

/// GET <platform>/health classified. Any HTTP status proves the origin is reachable; only 200 proves it is
/// the platform's API (app.* serves static files and answers 404 here — the same wrong-origin mistake the
/// claim's 405 message catches, caught before anything runs).
pub fn platform_outcome(result: &ProbeResult, platform_url: &str) -> Outcome {
    match result {
        ProbeResult::Status(200) => Outcome::Pass,
        ProbeResult::Status(status) => Outcome::Fail {
            problem: format!("{platform_url}/health answered HTTP {status} — that origin is not the platform API."),
            remedy: "PLATFORM_URL must be the platform's API origin (e.g. https://api.intentic.dev), not the web app.".to_string(),
        },
        ProbeResult::Unreachable(why) => Outcome::Fail {
            problem: format!("could not reach the platform at {platform_url} — {why}"),
            remedy: "check this device's internet connection (DNS, proxy, firewall), then re-run.".to_string(),
        },
    }
}

pub fn check_platform(platform_url: &str) -> Outcome {
    let result = match crate::platform::agent_for(platform_url)
        .get(format!("{platform_url}/health"))
        .call()
    {
        Ok(response) => ProbeResult::Status(response.status().as_u16()),
        Err(ureq::Error::StatusCode(status)) => ProbeResult::Status(status),
        Err(err) => ProbeResult::Unreachable(err.to_string()),
    };
    platform_outcome(&result, platform_url)
}

//
// Cloudflare token — own-tunnel path only; the reachability fabric's credential.
//

pub fn check_cloudflare(token: &str) -> Outcome {
    match crate::cloudflare::validate_token(token) {
        Ok(()) => Outcome::Pass,
        Err(fail) => Outcome::Fail {
            problem: "the Cloudflare API token was rejected.".to_string(),
            remedy: fail.0,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fail(name: &'static str) -> Finding {
        Finding {
            name,
            outcome: Outcome::Fail {
                problem: format!("{name} broke"),
                remedy: format!("fix {name}"),
            },
        }
    }

    #[test]
    fn only_the_shims_own_marker_stands_in_for_the_windows_probe() {
        assert_eq!(PREPARED, "INTENTIC_PREPARED");
        assert!(just_prepared(Some("1")));
        // Unset, or anything but the shim's own spelling: the probe runs, as it did before the marker existed.
        assert!(!just_prepared(None));
        assert!(!just_prepared(Some("")));
        assert!(!just_prepared(Some("true")));
    }

    #[cfg(unix)]
    #[test]
    fn while_docker_is_down_the_disk_of_its_usual_folder_is_measured() {
        let here = |path: &str| ["/var/lib/docker", "/srv/docker"].contains(&path);
        assert_eq!(docker_place("", here), "/var/lib/docker");
        assert_eq!(docker_place("/srv/docker", here), "/srv/docker");
        assert_eq!(docker_place("/not/here", here), "/");
        assert_eq!(docker_place("", |_| false), "/");
    }

    #[test]
    fn summary_is_none_when_nothing_failed() {
        let findings = vec![
            Finding {
                name: "Docker",
                outcome: Outcome::Pass,
            },
            Finding {
                name: "Disk space",
                outcome: Outcome::Warn {
                    problem: "tight".into(),
                },
            },
            Finding {
                name: "Windows disk",
                outcome: Outcome::Skip { why: "n/a".into() },
            },
        ];
        assert!(failure_summary(&findings).is_none());
    }

    #[test]
    fn summary_names_every_failure_with_its_fix() {
        let findings = vec![
            fail("Docker"),
            Finding {
                name: "Platform",
                outcome: Outcome::Pass,
            },
            fail("Cloudflare token"),
        ];
        let summary = failure_summary(&findings).expect("two failures");
        assert!(summary.contains("2 problems"));
        assert!(summary.contains("1. Docker"));
        assert!(summary.contains("2. Cloudflare token"));
        assert!(summary.contains("fix Docker"));
        assert!(summary.contains("fix Cloudflare token"));
    }

    #[test]
    fn wire_failures_carry_only_hard_failures() {
        let findings = vec![
            fail("Docker"),
            Finding {
                name: "Disk space",
                outcome: Outcome::Warn {
                    problem: "tight".into(),
                },
            },
        ];
        let wire = wire_failures(&findings);
        assert_eq!(wire.len(), 1);
        assert_eq!(wire[0].check, "Docker");
        assert_eq!(wire[0].problem, "Docker broke");
        assert_eq!(wire[0].remedy, "fix Docker");
    }

    #[test]
    fn docker_classification_covers_the_four_states() {
        let base = DockerFacts {
            cli_present: true,
            daemon_reachable: true,
            platform_problem: None,
            socket_needs_group: false,
            daemon_silent: false,
            user: "dev".into(),
        };
        assert!(matches!(docker_outcome(&base), Outcome::Pass));
        assert!(matches!(
            docker_outcome(&DockerFacts {
                cli_present: false,
                ..base_clone(&base)
            }),
            Outcome::Fail { .. }
        ));
        let group = docker_outcome(&DockerFacts {
            daemon_reachable: false,
            socket_needs_group: true,
            ..base_clone(&base)
        });
        match group {
            Outcome::Fail { remedy, .. } => assert!(remedy.contains("usermod -aG docker dev")),
            _ => panic!("group case must fail with the usermod remedy"),
        }
        let platform = docker_outcome(&DockerFacts {
            platform_problem: Some((
                "windows containers".into(),
                "switch to Linux containers".into(),
            )),
            ..base_clone(&base)
        });
        match platform {
            Outcome::Fail { problem, remedy } => {
                assert_eq!(problem, "windows containers");
                assert_eq!(remedy, "switch to Linux containers");
            }
            _ => panic!("platform mismatch must fail"),
        }
        // A stuck engine is named as stuck, with the command that restarts it, never as "start Docker".
        match docker_outcome(&DockerFacts {
            daemon_reachable: false,
            daemon_silent: true,
            ..base_clone(&base)
        }) {
            Outcome::Fail { problem, remedy } => {
                assert!(problem.contains("running but stuck"));
                assert!(remedy.contains("ic sandbox fix"));
            }
            _ => panic!("a silent engine must fail"),
        }
    }

    fn base_clone(facts: &DockerFacts) -> DockerFacts {
        DockerFacts {
            cli_present: facts.cli_present,
            daemon_reachable: facts.daemon_reachable,
            platform_problem: facts.platform_problem.clone(),
            socket_needs_group: facts.socket_needs_group,
            daemon_silent: facts.daemon_silent,
            user: facts.user.clone(),
        }
    }

    #[test]
    fn disk_thresholds_bracket_the_image() {
        assert!(matches!(
            disk_outcome(Some(20 * 1024 * 1024), "/"),
            Outcome::Pass
        ));
        assert!(matches!(
            disk_outcome(Some(10 * 1024 * 1024), "/"),
            Outcome::Warn { .. }
        ));
        assert!(matches!(
            disk_outcome(Some(2 * 1024 * 1024), "/"),
            Outcome::Fail { .. }
        ));
        assert!(matches!(disk_outcome(None, "/"), Outcome::Skip { .. }));
    }

    #[test]
    fn df_posix_output_parses_and_garbage_does_not() {
        let df = "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda1 102400000 51200000 46080000 53% /\n";
        assert_eq!(parse_df_avail(df), Some(46_080_000));
        assert_eq!(parse_df_avail(""), None);
        assert_eq!(
            parse_df_avail("df: /nope: No such file or directory\n"),
            None
        );
    }

    #[test]
    fn platform_probe_separates_wrong_origin_from_unreachable() {
        assert!(matches!(
            platform_outcome(&ProbeResult::Status(200), "https://api.intentic.dev"),
            Outcome::Pass
        ));
        match platform_outcome(&ProbeResult::Status(404), "https://app.intentic.dev") {
            Outcome::Fail { remedy, .. } => assert!(remedy.contains("API origin")),
            _ => panic!("404 is the wrong-origin case"),
        }
        match platform_outcome(
            &ProbeResult::Unreachable("dns error".into()),
            "https://api.intentic.dev",
        ) {
            Outcome::Fail { remedy, .. } => assert!(remedy.contains("internet connection")),
            _ => panic!("unreachable is the no-network case"),
        }
    }
}
