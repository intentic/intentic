//! THE ENGINE'S DISK (2026-11-03). Every sandbox on a Windows PC and every compose project its owner runs on the intentic
//! engine write to one ext4 disk inside its distro (a VHDX that reads as about 1 TB). On rog, 2026-11-03, one sandbox's
//! history volume (462 GB, nearly all Rust `target/` in conversation checkouts) filled it, and an unrelated Postgres of
//! the owner's PANICked on ENOSPC and stayed down. Nothing said so beforehand: Windows and WSL's own `df` show other
//! disks, a sandbox's disk-pressure watch can clean only its own checkouts, and `ic sandbox tidy` runs once a day. So:
//! - `ic engine disk` reads the disk from inside the distro (one `df` through `wsl.exe --exec`), and the level that makes
//!   ([`level`]). The level is read off what a process that is NOT root may still write: ext4 holds 5% back for root
//!   (54 GB of rog's disk), and a database in a container writes as its own user, so it meets ENOSPC there first;
//! - `--consumers` names what takes the space and whose it is (disk_consumers.rs). Docker measures every volume for it,
//!   which took from one minute to more than ten on rog, so a measurement is kept and reused for `--max-age` minutes,
//!   and `--kept` answers from it at any age without measuring;
//! - `--relieve` clears what is nobody's data, more of it at each level ([`relief_for`]): the build cache and dangling
//!   images, and when the disk is all but full the ballast the keeper holds back (rootfs/intentic-engine, THE DISK'S
//!   BALLAST). Never a volume, never an image a sandbox or a person can still use.
//! - On Windows, the drive holding the VHDX can run out before ext4 does; ic caps the reading and writes a host hint.
//!   The level is also the DRIVE's own, and the worse of the two ([`level`]): the drive is shared with every other
//!   distro and program on it, so an engine disk that still has room can sit on a drive that has none.
//! - DOCKER DESKTOP TOO (2026-12-05). This read only the intentic engine, and on a PC whose sandboxes run on Docker
//!   Desktop it answered `notOurs`. omen is one: its C: (953 GB) held Docker Desktop's docker_data.vhdx (320 GB on the
//!   drive, 263 GB of it volumes), the CI distro's (204 GB), and ran 30–70 GB free for a whole day, then to 0 bytes,
//!   taking Docker Desktop and every sandbox and runner on it down, while the machine agent logged "engine disk: not
//!   watched — this PC's sandboxes run on Docker Desktop" once every ten minutes. Docker Desktop's data disk is read
//!   the same way, through its own `docker-desktop` distro, and relieved through the same Docker prunes.
//! - THE HOST'S RESERVE (2026-12-08). A computer lending itself as a runner keeps a share of its drive free for its owner
//!   and CI (`_shared/sandbox-contract` schemas/host-reserve.ts). The machine agent keeps it: the drive's pressure is its
//!   call now, so the answer also says `diskLevel`, the engine's own disk's level alone, uncapped by the drive. When the
//!   drive is under the reserve it asks for relief at least at a level ([`relief_level`], `--relieve-level`), which the
//!   drive's own lines may not call short yet, and for a trim (`--trim`): the blocks a prune frees inside stay on the
//!   drive until the guest discards them, and only then does a sparse VHDX (`host.sparse`) give them back.
//!
//! The machine agent asks every minute and tells the owner once per level crossed
//! (`_devices/machine/src/device/sandbox-rounds/host-reserve/host-reserve.ts`).
#![cfg_attr(not(windows), allow(dead_code))]

use std::time::Duration;

use serde_json::{json, Value};

use super::disk_consumers::{self, Breakdown};
use super::Kind;
use crate::ui;
use crate::util::{Fail, Result};

const MIB: u64 = 1024 * 1024;

/// Under this share of the disk left to write, it is low: the sandboxes' own watch says low at the same share of their
/// history volume, which on this engine is this disk (`_sandbox/sandbox/src/system/resources/storage/disk-pressure.ts`).
pub const LOW_BELOW_PERCENT: u64 = 10;
/// Under this share, critical: one more big build or pull from full.
pub const CRITICAL_BELOW_PERCENT: u64 = 5;
/// The ballast the keeper holds back: this share of the disk, within the two bounds below. Big enough that giving it
/// back lets a database checkpoint, git finish a pack and the sandboxes' reapers start; small enough not to matter on
/// a disk with room.
pub const BALLAST_PERCENT: u64 = 2;
pub const BALLAST_MIN_MIB: u64 = 2 * 1024;
pub const BALLAST_MAX_MIB: u64 = 10 * 1024;
/// Where the keeper keeps it: on the engine's own disk, outside Docker's data root, so nothing Docker does counts it.
pub const BALLAST_PATH: &str = "/var/lib/intentic-engine/ballast";
/// Docker's data root in the distro (the keeper's `--data-root`).
pub const DATA_ROOT: &str = "/var/lib/docker";

/// What the distro is asked: the data root's `df` line, then the ballast's size in bytes (0 when there is none).
pub fn disk_script() -> String {
    format!("df -Pk {DATA_ROOT} | tail -n 1; stat -c %s {BALLAST_PATH} 2>/dev/null || echo 0")
}

/// Docker Desktop's own WSL distro, which mounts its data disk (docker_data.vhdx, host_disk.rs) here.
pub const DOCKER_DESKTOP_DISTRO: &str = "docker-desktop";
pub const DOCKER_DESKTOP_DATA_ROOT: &str = "/mnt/docker-desktop-disk";

/// The same reading of Docker Desktop's data disk, in its distro's busybox: `/var/lib/docker` where an older Docker
/// Desktop has no such mount, and no ballast (0), which is the intentic engine's keeper's alone.
pub fn docker_desktop_disk_script() -> String {
    format!(
        "d={DOCKER_DESKTOP_DATA_ROOT}; [ -d \"$d\" ] || d={DATA_ROOT}; df -Pk \"$d\" | tail -n 1; echo 0"
    )
}

/// How long `df` gets: it answers in milliseconds, and wsl.exe retries once on its own service timing out.
const READ_LIMIT: Duration = Duration::from_secs(20);
/// How long one prune gets: a cache of 80 GB is gone in a minute or two.
const PRUNE_LIMIT: Duration = Duration::from_secs(600);
/// How long a trim gets: the first on a disk of a terabyte with hundreds of gigabytes never discarded takes minutes, every
/// later one seconds.
const TRIM_LIMIT: Duration = Duration::from_secs(300);
/// The image that trims Docker Desktop's data disk ([`docker_trim_args`]).
pub const TRIM_IMAGE: &str = "alpine:3";

/// How Docker Desktop's data disk is trimmed: Docker's data root bound into a privileged helper, whose `fstrim` discards
/// the disk's free blocks, as `_tools/scripts/ci/wsl-maintenance.ps1` (Invoke-Trim) and the CI fleet service trim omen's.
/// Not `fstrim` in the `docker-desktop` distro, beside its `df` above: that distro's busybox is Docker's to
/// build and need not carry the applet. Pure.
pub fn docker_trim_args() -> [&'static str; 11] {
    [
        "run",
        "--rm",
        "--privileged",
        "--network",
        "none",
        "-v",
        "/var/lib/docker:/t",
        TRIM_IMAGE,
        "fstrim",
        "-v",
        "/t",
    ]
}

/// What a trim came to, from its exit and its output: fstrim's own line (`/: 12.3 GiB (13207024640 bytes) trimmed`), or
/// why not. wsl.exe reads a run cut short at `limit` as exit -1 with nothing said. Pure.
pub fn trim_said(
    code: i32,
    stdout: &str,
    stderr: &str,
    limit: Duration,
) -> std::result::Result<String, String> {
    let last = |text: &str| {
        text.lines()
            .map(str::trim)
            .rfind(|line| !line.is_empty())
            .map(str::to_string)
    };
    if code == 0 {
        return Ok(last(stdout).unwrap_or_else(|| "trimmed".to_string()));
    }
    Err(last(stderr).or_else(|| last(stdout)).unwrap_or_else(|| {
        if code == -1 {
            format!(
                "fstrim did not finish within {} minutes",
                limit.as_secs() / 60
            )
        } else {
            format!("fstrim ended with {code} and said nothing")
        }
    }))
}

/// One reading of the engine's disk.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Reading {
    pub total_bytes: u64,
    /// What a process that is not root may still write (df's Available): where a database in a container stops.
    pub available_bytes: u64,
    /// Free blocks, root's reserve included.
    pub free_bytes: u64,
    /// The keeper's ballast, held back until the disk is all but full; 0 when there is none.
    pub ballast_bytes: u64,
    /// The unadjusted guest `df` values, retained for the machine agent's diagnostics.
    pub disk_total_bytes: u64,
    pub disk_available_bytes: u64,
    /// The drive's room under the VHDX is less than the guest's, or the drive's own level is the worse one.
    pub limited_by_drive: bool,
    /// Whose disk this is.
    pub engine: Kind,
    /// The Windows drive under the VHDX, `(free, total)`, when it was read: its own level counts ([`level`]).
    pub drive: Option<(u64, u64)>,
}

/// `df -Pk` (1024-blocks, used, available) and the ballast's bytes, as [`disk_script`] prints them. Pure.
pub fn parse_reading(said: &str) -> Option<Reading> {
    let lines: Vec<&str> = said
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    let df = lines.iter().find_map(|line| {
        let fields: Vec<&str> = line.split_whitespace().collect();
        let number = |at: usize| fields.get(at)?.parse::<u64>().ok();
        (fields.len() >= 6).then_some(())?;
        Some((number(1)?, number(2)?, number(3)?))
    })?;
    let (total_kib, used_kib, available_kib) = df;
    if total_kib == 0 {
        return None;
    }
    let ballast_bytes = lines
        .last()
        .and_then(|line| line.parse::<u64>().ok())
        .unwrap_or(0);
    Some(Reading {
        total_bytes: total_kib * 1024,
        available_bytes: available_kib * 1024,
        free_bytes: total_kib.saturating_sub(used_kib) * 1024,
        ballast_bytes,
        disk_total_bytes: total_kib * 1024,
        disk_available_bytes: available_kib * 1024,
        limited_by_drive: false,
        engine: Kind::Intentic,
        drive: None,
    })
}

/// A guest reading capped by the Windows drive under its VHDX ([`super::host_disk::effective`]), with the drive's own
/// numbers kept for its level. Pure.
pub fn capped(reading: Reading, host: Option<&super::host_disk::HostDisk>) -> Reading {
    let (total, available, limited) =
        super::host_disk::effective(reading.disk_total_bytes, reading.disk_available_bytes, host);
    let drive = host.map(|host| (host.free_bytes, host.total_bytes));
    let room = Reading {
        total_bytes: total,
        available_bytes: available,
        limited_by_drive: limited,
        drive,
        ..reading
    };
    let drive_worse = drive.is_some_and(|(free, total)| {
        level_of(total, free) > level_of(room.total_bytes, room.available_bytes)
    });
    Reading {
        limited_by_drive: limited || drive_worse,
        ..room
    }
}

/// How short the disk is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Level {
    Ok,
    Low,
    Critical,
    /// Less left than the ballast holds: writes are about to fail, and the ballast is given back.
    Full,
}

impl Level {
    pub fn id(self) -> &'static str {
        match self {
            Level::Ok => "ok",
            Level::Low => "low",
            Level::Critical => "critical",
            Level::Full => "full",
        }
    }
}

/// The ballast for a disk of `total` bytes: [`BALLAST_PERCENT`] of it, within its bounds. Pure.
pub fn ballast_bytes(total: u64) -> u64 {
    (total / 100 * BALLAST_PERCENT).clamp(BALLAST_MIN_MIB * MIB, BALLAST_MAX_MIB * MIB)
}

/// Where each level begins, in bytes left to write. `full` is the ballast's own size, never above `critical`, so the
/// ballast is given back only when less than it is left: given back earlier it is spent before the disk is full.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Lines {
    pub low: u64,
    pub critical: u64,
    pub full: u64,
    /// The keeper makes the ballast only with this much left, so that holding it back still leaves the disk `ok`.
    pub ballast_room: u64,
}

pub fn lines(total: u64) -> Lines {
    let low = total / 100 * LOW_BELOW_PERCENT;
    let critical = total / 100 * CRITICAL_BELOW_PERCENT;
    let ballast = ballast_bytes(total);
    Lines {
        low,
        critical,
        full: ballast.min(critical),
        ballast_room: low + ballast,
    }
}

/// The engine's own virtual disk's level, off the guest's `df` alone: neither capped by the drive under it nor the
/// drive's own (`diskLevel`). Pure.
pub fn disk_level(reading: &Reading) -> Level {
    level_of(reading.disk_total_bytes, reading.disk_available_bytes)
}

/// The disk's level, and the Windows drive's under it when that was read: the worse of the two. Pure.
pub fn level(reading: &Reading) -> Level {
    let disk = level_of(reading.total_bytes, reading.available_bytes);
    match reading.drive {
        Some((free, total)) => disk.max(level_of(total, free)),
        None => disk,
    }
}

/// The level of `left` bytes on a disk of `total`, against [`lines`]. Pure.
pub fn level_of(total: u64, left: u64) -> Level {
    let lines = lines(total);
    if left < lines.full {
        Level::Full
    } else if left < lines.critical {
        Level::Critical
    } else if left < lines.low {
        Level::Low
    } else {
        Level::Ok
    }
}

/// One thing relief clears. None of them is anybody's data: build cache is rebuilt by the next build that wants it, a
/// dangling image has no name left to run it by, and the ballast was held back for this moment.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Relief {
    Ballast,
    /// `all`: every cache record no build is using, not only the dangling ones.
    BuildCache {
        all: bool,
    },
    DanglingImages,
}

impl Relief {
    pub fn what(self) -> &'static str {
        match self {
            Relief::Ballast => "ballast",
            Relief::BuildCache { all: false } => "dangling build cache",
            Relief::BuildCache { all: true } => "build cache",
            Relief::DanglingImages => "dangling images",
        }
    }

    /// The docker command that clears it; None for the ballast, which is a file in the distro.
    pub fn docker_args(self) -> Option<&'static [&'static str]> {
        match self {
            Relief::Ballast => None,
            Relief::BuildCache { all: false } => Some(&["builder", "prune", "-f"]),
            Relief::BuildCache { all: true } => Some(&["builder", "prune", "-a", "-f"]),
            Relief::DanglingImages => Some(&["image", "prune", "-f"]),
        }
    }
}

/// What relief clears at a level, in order. At `full` the ballast goes first, so the prunes (which write as they go) and
/// every database on the disk have room at once. Pure.
pub fn relief_for(level: Level, ballast: u64) -> Vec<Relief> {
    match level {
        Level::Ok => Vec::new(),
        Level::Low => vec![Relief::BuildCache { all: false }, Relief::DanglingImages],
        Level::Critical => vec![Relief::BuildCache { all: true }, Relief::DanglingImages],
        Level::Full => {
            let mut steps = Vec::new();
            if ballast > 0 {
                steps.push(Relief::Ballast);
            }
            steps.extend([Relief::BuildCache { all: true }, Relief::DanglingImages]);
            steps
        }
    }
}

/// The level relief clears at: the reading's own, or `at_least` where that is worse (`--relieve-level`, the machine
/// agent's when the drive is under its reserve). Pure.
pub fn relief_level(before: &Reading, at_least: Option<Level>) -> Level {
    let own = level(before);
    at_least.map_or(own, |given| given.max(own))
}

/// What a prune says it reclaimed: its last `Total` line's size (`Total:\t1.2GB` from buildx, `Total reclaimed space:
/// 1.2GB` from the engine's own). Pure.
pub fn reclaimed(said: &str) -> Option<u64> {
    said.lines()
        .filter(|line| line.contains("Total"))
        .filter_map(|line| line.split_whitespace().last())
        .filter_map(crate::uninstall::parse_docker_size)
        .next_back()
}

/// What one relief step did.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Done {
    Cleared(Relief, u64),
    Failed(Relief, String),
}

/// What the engine's disk is, as far as this side can tell.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Seen {
    Measured(Reading),
    /// This PC's sandboxes run on an engine whose disk ic does not read (a Linux host's own Docker: its disk is the
    /// host's, which the sandboxes' own disk watch reads directly).
    NotOurs(Kind),
    /// The engine's distro is not running: nothing writes to its disk, and reading it would start it.
    Stopped(Kind),
    Unreadable(Kind, String),
}

/// The keeper-side numbers in one document, for `--json`. Pure.
pub fn reading_json(
    reading: &Reading,
    at: u64,
    host: Option<&super::host_disk::HostDisk>,
) -> Value {
    let lines = lines(reading.total_bytes);
    let mut answer = json!({
        "engine": reading.engine.id(),
        "state": "measured",
        "level": level(reading).id(),
        "diskLevel": disk_level(reading).id(),
        "totalBytes": reading.total_bytes,
        "availableBytes": reading.available_bytes,
        "diskTotalBytes": reading.disk_total_bytes,
        "diskAvailableBytes": reading.disk_available_bytes,
        "limitedBy": if reading.limited_by_drive { "drive" } else { "disk" },
        "freeBytes": reading.free_bytes,
        "ballastBytes": reading.ballast_bytes,
        "lines": {
            "low": lines.low,
            "critical": lines.critical,
            "full": lines.full,
            "ballastRoom": lines.ballast_room,
        },
        "measuredAt": at,
    });
    if let Some(host) = host {
        answer["host"] = json!({
            "drive": host.drive,
            "freeBytes": host.free_bytes,
            "totalBytes": host.total_bytes,
            "backingPath": host.backing_path,
            "backingBytes": host.backing_bytes,
        });
        if let Some(sparse) = host.sparse {
            answer["host"]["sparse"] = json!(sparse);
        }
    }
    answer
}

/// The `--json` answer for a disk that was not measured. Pure.
pub fn unmeasured_json(seen: &Seen) -> Value {
    match seen {
        Seen::Measured(reading) => reading_json(reading, 0, None),
        Seen::NotOurs(kind) => json!({
            "engine": kind.id(),
            "state": "notOurs",
            "reason": format!("this PC's sandboxes run on {}, whose disk ic does not watch.", kind.name()),
        }),
        Seen::Stopped(kind) => json!({
            "engine": kind.id(),
            "state": "stopped",
            "reason": format!("{} is not running, so nothing is writing to its disk.", kind.name()),
        }),
        Seen::Unreadable(kind, why) => json!({
            "engine": kind.id(),
            "state": "unreadable",
            "reason": why,
        }),
    }
}

/// Relief's outcome in the answer: what went, what would not, and the level it cleared at. Pure.
pub fn relief_json(done: &[Done], before: &Reading, at: Level) -> Value {
    let relieved: Vec<Value> = done
        .iter()
        .filter_map(|step| match step {
            Done::Cleared(relief, bytes) => Some(json!({ "what": relief.what(), "bytes": bytes })),
            Done::Failed(..) => None,
        })
        .collect();
    let failed: Vec<Value> = done
        .iter()
        .filter_map(|step| match step {
            Done::Failed(relief, why) => Some(json!({ "what": relief.what(), "reason": why })),
            Done::Cleared(..) => None,
        })
        .collect();
    json!({
        "relieved": relieved,
        "failed": failed,
        "reliefLevel": at.id(),
        "before": { "level": level(before).id(), "availableBytes": before.available_bytes },
    })
}

/// A trim's outcome in the answer: `{"ok": true, "said": …}` or `{"ok": false, "reason": …}`. Pure.
pub fn trim_json(trim: &std::result::Result<String, String>) -> Value {
    match trim {
        Ok(said) => json!({ "ok": true, "said": said }),
        Err(why) => json!({ "ok": false, "reason": why }),
    }
}

/// A count of bytes as a person reads it, in decimal units as Docker prints them: `462.0 GB`. Pure.
pub fn human(bytes: u64) -> String {
    const UNITS: [&str; 4] = ["KB", "MB", "GB", "TB"];
    let mut value = bytes as f64;
    if value < 1000.0 {
        return format!("{bytes} B");
    }
    let mut unit = 0;
    value /= 1000.0;
    while value >= 1000.0 && unit < UNITS.len() - 1 {
        value /= 1000.0;
        unit += 1;
    }
    format!("{value:.1} {}", UNITS[unit])
}

/// The disk in one sentence: how much is left to write, of how much. Pure.
pub fn sentence(reading: &Reading) -> String {
    let percent = reading.available_bytes.saturating_mul(100) / reading.total_bytes.max(1);
    format!(
        "{} of {} left to write ({percent}%)",
        human(reading.available_bytes),
        human(reading.total_bytes)
    )
}

// ---------------------------------------------------------------------------------------------------------------------
// Reading and relieving the real disk: Windows, where the engine is.
// ---------------------------------------------------------------------------------------------------------------------

/// The engine's disk now: one `wsl.exe --exec` into its distro, and only while that distro runs, since `wsl -d` would
/// start a stopped one.
pub fn look() -> Seen {
    super::host_disk::refresh_hints();
    match super::in_use() {
        Kind::Intentic => look_into_engine(),
        Kind::DockerDesktop => look_into_docker_desktop(),
        kind @ Kind::Native => Seen::NotOurs(kind),
    }
}

#[cfg(windows)]
fn look_into_engine() -> Seen {
    let Some(record) = super::EngineRecord::load() else {
        return look_into_docker_desktop();
    };
    read_distro(Kind::Intentic, &record.distro, &disk_script())
}

#[cfg(windows)]
fn look_into_docker_desktop() -> Seen {
    read_distro(
        Kind::DockerDesktop,
        DOCKER_DESKTOP_DISTRO,
        &docker_desktop_disk_script(),
    )
}

/// One `df` in an engine's distro, capped by the Windows drive under its VHDX.
#[cfg(windows)]
fn read_distro(kind: Kind, distro: &str, script: &str) -> Seen {
    let running = super::wsl::running_distros();
    if !running.iter().any(|name| name.eq_ignore_ascii_case(distro)) {
        return Seen::Stopped(kind);
    }
    let args = ["-d", distro, "-u", "root", "--exec", "sh", "-c", script];
    match super::wsl::run_wsl(&args, READ_LIMIT) {
        Ok((0, said, _)) => parse_reading(&said)
            .map(|reading| {
                let host = super::host_disk::measure(kind);
                Seen::Measured(capped(
                    Reading {
                        engine: kind,
                        ..reading
                    },
                    host.as_ref(),
                ))
            })
            .unwrap_or_else(|| {
                Seen::Unreadable(kind, format!("df in {distro} said: {}", said.trim()))
            }),
        Ok((code, said, stderr)) => Seen::Unreadable(
            kind,
            format!(
                "df in {distro} ended with {code}: {}",
                if stderr.trim().is_empty() {
                    said.trim()
                } else {
                    stderr.trim()
                }
            ),
        ),
        Err(why) => Seen::Unreadable(kind, why),
    }
}

#[cfg(not(windows))]
fn look_into_engine() -> Seen {
    Seen::NotOurs(Kind::Native)
}

#[cfg(not(windows))]
fn look_into_docker_desktop() -> Seen {
    Seen::NotOurs(Kind::Native)
}

/// Clear one thing. Docker's own prunes go through the engine in use; the ballast is a file in the distro.
fn apply(relief: Relief, ballast: u64) -> Done {
    let Some(args) = relief.docker_args() else {
        return match release_ballast() {
            Ok(()) => Done::Cleared(relief, ballast),
            Err(why) => Done::Failed(relief, why),
        };
    };
    match crate::docker::capture_bounded(args, PRUNE_LIMIT) {
        Ok(ran) if ran.timed_out => Done::Failed(
            relief,
            format!(
                "docker {} did not finish within {} minutes",
                args.join(" "),
                PRUNE_LIMIT.as_secs() / 60
            ),
        ),
        Ok(ran) if ran.code == Some(0) => {
            Done::Cleared(relief, reclaimed(&ran.stdout).unwrap_or(0))
        }
        Ok(ran) => Done::Failed(
            relief,
            ran.stderr
                .lines()
                .last()
                .unwrap_or("no reason given")
                .to_string(),
        ),
        Err(Fail(why)) => Done::Failed(relief, why),
    }
}

#[cfg(windows)]
fn release_ballast() -> std::result::Result<(), String> {
    let record = super::EngineRecord::load().ok_or("the engine has no record on this PC")?;
    let args = [
        "-d",
        record.distro.as_str(),
        "-u",
        "root",
        "--exec",
        "rm",
        "-f",
        BALLAST_PATH,
    ];
    match super::wsl::run_wsl(&args, READ_LIMIT)? {
        (0, _, _) => Ok(()),
        (code, _, stderr) => Err(format!("rm ended with {code}: {}", stderr.trim())),
    }
}

#[cfg(not(windows))]
fn release_ballast() -> std::result::Result<(), String> {
    Err("the ballast is on the intentic engine, which runs only on Windows".to_string())
}

/// Discard the free blocks of an engine's disk, so a sparse VHDX gives them back to the drive. Only an engine whose disk
/// ic reads: a Linux host's own Docker is the host's disk, which is nobody's here to trim.
fn trim(engine: Kind) -> std::result::Result<String, String> {
    match engine {
        Kind::Intentic => trim_engine(),
        Kind::DockerDesktop => {
            match crate::docker::capture_bounded(&docker_trim_args(), TRIM_LIMIT) {
                Ok(ran) if ran.timed_out => Err(format!(
                    "fstrim did not finish within {} minutes",
                    TRIM_LIMIT.as_secs() / 60
                )),
                Ok(ran) => trim_said(ran.code.unwrap_or(-1), &ran.stdout, &ran.stderr, TRIM_LIMIT),
                Err(Fail(why)) => Err(why),
            }
        }
        Kind::Native => Err(format!("{}'s disk is not ic's to trim", engine.name())),
    }
}

#[cfg(windows)]
fn trim_engine() -> std::result::Result<String, String> {
    let record = super::EngineRecord::load().ok_or("the engine has no record on this PC")?;
    super::compact::fstrim_said(&record.distro, TRIM_LIMIT)
}

#[cfg(not(windows))]
fn trim_engine() -> std::result::Result<String, String> {
    Err("the intentic engine runs only on Windows".to_string())
}

/// Relieve the disk at `at` ([`relief_level`]), then read it again.
fn relieve(before: &Reading, at: Level) -> (Vec<Done>, Reading) {
    let steps = relief_for(at, before.ballast_bytes);
    if steps.is_empty() {
        return (Vec::new(), *before);
    }
    let done: Vec<Done> = steps
        .into_iter()
        .map(|step| apply(step, before.ballast_bytes))
        .collect();
    let after = match look() {
        Seen::Measured(after) => after,
        _ => *before,
    };
    (done, after)
}

/// `ic engine disk` as the CLI hands it over.
pub struct DiskArgs {
    pub json: bool,
    pub consumers: bool,
    pub max_age_minutes: u64,
    /// With `consumers`: the kept measurement however old, never one made now.
    pub kept: bool,
    pub relieve: bool,
    /// With `relieve`: clear at least as much as this level does, however much room the disk has.
    pub relieve_level: Option<Level>,
    /// After any relief, discard the disk's free blocks and read it again.
    pub trim: bool,
}

pub fn run(args: DiskArgs) -> Result<()> {
    let seen = look();
    let Seen::Measured(before) = seen else {
        if args.json {
            // allow(terminal-output): --json: one document on stdout for the machine agent.
            println!("{}", unmeasured_json(&seen));
            return Ok(());
        }
        return match seen {
            Seen::Unreadable(kind, why) => Err(Fail(format!(
                "could not read {}'s disk: {why}",
                kind.name()
            ))),
            other => {
                ui::quiet(
                    unmeasured_json(&other)["reason"]
                        .as_str()
                        .unwrap_or_default(),
                );
                Ok(())
            }
        };
    };
    let at = relief_level(&before, args.relieve_level);
    if args.relieve && !args.json {
        ui::act(&format!(
            "Clearing what is nobody's data on {}'s disk{}",
            before.engine.name(),
            match args.relieve_level {
                Some(_) if at != level(&before) => format!(", as much as at {}", at.id()),
                _ => String::new(),
            }
        ));
    }
    let (done, reading) = if args.relieve {
        relieve(&before, at)
    } else {
        (Vec::new(), before)
    };
    // After the relief, so the blocks the prunes freed are among those discarded; read again, so the answer's reading and
    // drive are what the trim left.
    let trimmed = args.trim.then(|| {
        if !args.json {
            ui::act("Trimming the disk's free blocks (fstrim)");
        }
        trim(reading.engine)
    });
    let reading = match trimmed.is_some().then(look) {
        Some(Seen::Measured(after)) => after,
        _ => reading,
    };
    let breakdown = args.consumers.then(|| {
        if !args.json && !args.kept {
            ui::act(
                "Measuring what takes the space (Docker reads every volume: minutes on a big disk)",
            );
        }
        disk_consumers::current(args.max_age_minutes, args.kept)
    });
    let now = crate::sandbox::now_ms();
    if args.json {
        let host = super::host_disk::measure(reading.engine);
        let mut answer = reading_json(&reading, now, host.as_ref());
        if args.relieve {
            merge(&mut answer, relief_json(&done, &before, at));
        }
        if let Some(trimmed) = &trimmed {
            answer["trim"] = trim_json(trimmed);
        }
        if let Some(breakdown) = &breakdown {
            merge(&mut answer, disk_consumers::breakdown_json(breakdown));
        }
        // allow(terminal-output): --json: one document on stdout for the machine agent.
        println!("{answer}");
        return Ok(());
    }
    print_human(
        &reading,
        args.relieve.then_some(&done[..]),
        trimmed.as_ref(),
        breakdown.as_ref(),
    );
    Ok(())
}

fn merge(into: &mut Value, from: Value) {
    if let (Some(into), Value::Object(from)) = (into.as_object_mut(), from) {
        into.extend(from);
    }
}

fn print_human(
    reading: &Reading,
    done: Option<&[Done]>,
    trimmed: Option<&std::result::Result<String, String>>,
    breakdown: Option<&std::result::Result<Breakdown, String>>,
) {
    let level = level(reading);
    let lines = lines(reading.total_bytes);
    if let Some(done) = done {
        if done.is_empty() {
            ui::done("Nothing to clear: the disk is not short.");
        } else {
            for step in done {
                match step {
                    Done::Cleared(relief, bytes) => {
                        ui::detail(&format!("{}: {} cleared", relief.what(), human(*bytes)))
                    }
                    Done::Failed(relief, why) => {
                        ui::note(&format!("{} was not cleared: {why}", relief.what()))
                    }
                }
            }
            ui::done("Cleared what is nobody's data. Volumes are never touched.");
        }
    }
    match trimmed {
        Some(Ok(said)) => ui::detail(&format!("trim: {said}")),
        Some(Err(why)) => ui::note(&format!("The disk was not trimmed: {why}")),
        None => {}
    }
    ui::report("intentic · engine disk", None);
    let ballast = if reading.ballast_bytes > 0 {
        format!(
            "{} held back, given back when less than {} is left",
            human(reading.ballast_bytes),
            human(lines.full)
        )
    } else {
        format!(
            "none held now; the keeper holds {} back once {} is left",
            human(ballast_bytes(reading.total_bytes)),
            human(lines.ballast_room)
        )
    };
    ui::fields(&[
        ("Disk".to_string(), sentence(reading)),
        (
            "Level".to_string(),
            format!(
                "{} (low under {}, critical under {})",
                level.id(),
                human(lines.low),
                human(lines.critical)
            ),
        ),
        (
            "Root's reserve".to_string(),
            human(reading.free_bytes.saturating_sub(reading.available_bytes)),
        ),
        ("Ballast".to_string(), ballast),
    ]);
    if reading.limited_by_drive {
        if let Some(host) = super::host_disk::measure(reading.engine) {
            ui::note(&format!(
                "{} is the limit: {} free of {}, under {}'s virtual disk ({} of it on the drive).",
                host.drive,
                human(host.free_bytes),
                human(host.total_bytes),
                reading.engine.name(),
                human(host.backing_bytes)
            ));
        }
    }
    match breakdown {
        Some(Ok(breakdown)) => disk_consumers::print_human(breakdown),
        Some(Err(why)) => ui::note(&format!(
            "What takes the space could not be measured: {why}"
        )),
        None => ui::later(&[(
            "what takes the space".to_string(),
            "ic engine disk --consumers".to_string(),
        )]),
    }
    if level != Level::Ok && done.is_none() {
        ui::later(&[(
            "clear build cache and dangling images".to_string(),
            "ic engine disk --relieve".to_string(),
        )]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const GIB: u64 = 1024 * MIB;
    const TB: u64 = 1_000_000_000_000;

    fn reading(total: u64, available: u64) -> Reading {
        Reading {
            total_bytes: total,
            available_bytes: available,
            free_bytes: available,
            ballast_bytes: 0,
            disk_total_bytes: total,
            disk_available_bytes: available,
            limited_by_drive: false,
            engine: Kind::Intentic,
            drive: None,
        }
    }

    #[test]
    fn the_reading_is_df_in_kib_and_the_ballast_in_bytes() {
        // rog's engine on 2026-11-03, as the distro printed it.
        let said = "/dev/sde             1055762868 956303376  45756020  95% /\n10737418240\n";
        assert_eq!(
            parse_reading(said),
            Some(Reading {
                total_bytes: 1_055_762_868 * 1024,
                available_bytes: 45_756_020 * 1024,
                free_bytes: (1_055_762_868 - 956_303_376) * 1024,
                ballast_bytes: 10_737_418_240,
                disk_total_bytes: 1_055_762_868 * 1024,
                disk_available_bytes: 45_756_020 * 1024,
                limited_by_drive: false,
                engine: Kind::Intentic,
                drive: None,
            })
        );
        // No ballast: stat failed and the script said 0.
        assert_eq!(
            parse_reading("/dev/sde 100 40 50 45% /\n0").map(|r| r.ballast_bytes),
            Some(0)
        );
        assert_eq!(
            parse_reading("df: /var/lib/docker: No such file or directory\n0"),
            None
        );
        assert_eq!(parse_reading(""), None);
    }

    #[test]
    fn the_level_is_read_off_what_a_process_that_is_not_root_may_write() {
        let total = TB;
        assert_eq!(level(&reading(total, total / 100 * 10)), Level::Ok);
        assert_eq!(level(&reading(total, total / 100 * 10 - 1)), Level::Low);
        assert_eq!(level(&reading(total, total / 100 * 5 - 1)), Level::Critical);
        // On a 1 TB disk the ballast is its 10 GiB ceiling, and full begins under it.
        assert_eq!(level(&reading(total, 10 * GIB)), Level::Critical);
        assert_eq!(level(&reading(total, 10 * GIB - 1)), Level::Full);
        // rog's after the hand clean-up: 46.8 GB left of 1.08 TB is under the critical line.
        let rog = parse_reading("/dev/sde 1055762868 956303376 45756020 95% /\n0")
            .expect("rog's line reads");
        assert_eq!(level(&rog), Level::Critical);
    }

    #[test]
    fn the_ballast_is_two_percent_within_two_and_ten_gib_and_full_never_passes_critical() {
        assert_eq!(ballast_bytes(TB), 10 * GIB);
        assert_eq!(ballast_bytes(200_000_000_000), 4_000_000_000);
        assert_eq!(ballast_bytes(50_000_000_000), 2 * GIB);
        // A 30 GB disk: its 2 GiB ballast is more than its critical 1.5 GB, so full begins at critical.
        let small = lines(30_000_000_000);
        assert_eq!(small.critical, 1_500_000_000);
        assert_eq!(small.full, 1_500_000_000);
        // The keeper makes it only where holding it back still leaves the disk ok.
        let big = lines(TB);
        assert_eq!(big.ballast_room, big.low + 10 * GIB);
        assert_eq!(level(&reading(TB, big.ballast_room - 10 * GIB)), Level::Ok);
    }

    #[test]
    fn relief_clears_more_at_each_level_and_gives_the_ballast_back_first_and_only_when_full() {
        assert_eq!(relief_for(Level::Ok, 10 * GIB), Vec::<Relief>::new());
        assert_eq!(
            relief_for(Level::Low, 10 * GIB),
            vec![Relief::BuildCache { all: false }, Relief::DanglingImages]
        );
        assert_eq!(
            relief_for(Level::Critical, 10 * GIB),
            vec![Relief::BuildCache { all: true }, Relief::DanglingImages]
        );
        assert_eq!(
            relief_for(Level::Full, 10 * GIB),
            vec![
                Relief::Ballast,
                Relief::BuildCache { all: true },
                Relief::DanglingImages
            ]
        );
        assert_eq!(
            relief_for(Level::Full, 0),
            vec![Relief::BuildCache { all: true }, Relief::DanglingImages]
        );
        // Nothing relief runs names a volume, a container or an image anybody can use.
        for relief in relief_for(Level::Full, 1) {
            let args = relief.docker_args().unwrap_or_default().join(" ");
            assert!(
                !args.contains("volume") && !args.contains("system") && !args.contains("container"),
                "{args}"
            );
            assert_ne!(args, "image prune -a -f");
        }
    }

    #[test]
    fn what_a_prune_reclaimed_is_its_total_line() {
        assert_eq!(
            reclaimed("ID\tRECLAIMABLE\tSIZE\nabc\ttrue\t1.2GB\nTotal:\t11.19GB"),
            Some(11_190_000_000)
        );
        assert_eq!(
            reclaimed("Deleted Images:\ndeleted: sha256:1\n\nTotal reclaimed space: 512.5MB"),
            Some(512_500_000)
        );
        assert_eq!(reclaimed("Total reclaimed space: 0B"), Some(0));
        assert_eq!(reclaimed(""), None);
    }

    #[test]
    fn the_json_answer_names_the_level_and_the_lines_it_was_read_against() {
        let answer = reading_json(
            &Reading {
                total_bytes: TB,
                available_bytes: 40_000_000_000,
                free_bytes: 90_000_000_000,
                ballast_bytes: 0,
                disk_total_bytes: TB,
                disk_available_bytes: 40_000_000_000,
                limited_by_drive: false,
                engine: Kind::Intentic,
                drive: None,
            },
            7,
            None,
        );
        assert_eq!(answer["state"], "measured");
        assert_eq!(answer["level"], "critical");
        assert_eq!(answer["diskLevel"], "critical");
        assert_eq!(answer["availableBytes"], 40_000_000_000u64);
        assert_eq!(answer["diskTotalBytes"], TB);
        assert_eq!(answer["diskAvailableBytes"], 40_000_000_000u64);
        assert_eq!(answer["limitedBy"], "disk");
        assert!(answer.get("host").is_none());
        assert_eq!(answer["lines"]["low"], 100_000_000_000u64);
        assert_eq!(answer["lines"]["full"], 10 * GIB);
        assert_eq!(answer["measuredAt"], 7);
        assert_eq!(
            unmeasured_json(&Seen::NotOurs(Kind::DockerDesktop))["state"],
            "notOurs"
        );
        assert_eq!(
            unmeasured_json(&Seen::Stopped(Kind::Intentic))["state"],
            "stopped"
        );
        assert_eq!(
            unmeasured_json(&Seen::Unreadable(Kind::Intentic, "x".into()))["reason"],
            "x"
        );
        let before = reading(TB, 9 * GIB);
        let done = [
            Done::Cleared(Relief::Ballast, 10 * GIB),
            Done::Failed(Relief::DanglingImages, "busy".into()),
        ];
        assert_eq!(
            relief_json(&done, &before, Level::Full),
            json!({
                "relieved": [{ "what": "ballast", "bytes": 10 * GIB }],
                "failed": [{ "what": "dangling images", "reason": "busy" }],
                "reliefLevel": "full",
                "before": { "level": "full", "availableBytes": 9 * GIB },
            })
        );
    }

    #[test]
    fn relief_clears_at_the_level_asked_for_or_the_disks_own_where_that_is_worse() {
        // A disk with room: nothing is cleared, unless the drive under it is under the host's reserve.
        let roomy = reading(TB, 500_000_000_000);
        assert_eq!(relief_level(&roomy, None), Level::Ok);
        assert_eq!(relief_level(&roomy, Some(Level::Critical)), Level::Critical);
        assert_eq!(
            relief_for(relief_level(&roomy, Some(Level::Critical)), 10 * GIB),
            vec![Relief::BuildCache { all: true }, Relief::DanglingImages]
        );
        // Never less than the disk's own: a full disk is relieved as full, ballast first, whatever was asked.
        let full = Reading {
            ballast_bytes: 10 * GIB,
            ..reading(TB, 9 * GIB)
        };
        assert_eq!(relief_level(&full, Some(Level::Low)), Level::Full);
        assert_eq!(
            relief_for(
                relief_level(&full, Some(Level::Critical)),
                full.ballast_bytes
            )[0],
            Relief::Ballast
        );
    }

    #[test]
    fn a_trim_answers_fstrims_own_line_or_why_not() {
        let limit = Duration::from_secs(300);
        assert_eq!(
            trim_said(0, "/: 12.3 GiB (13207024640 bytes) trimmed\n", "", limit),
            Ok("/: 12.3 GiB (13207024640 bytes) trimmed".to_string())
        );
        // busybox's, in the helper that trims Docker Desktop's disk, after a pull's chatter on stderr.
        assert_eq!(
            trim_said(
                0,
                "/t: 52613349376 bytes trimmed",
                "Unable to find image 'alpine:3' locally",
                limit
            ),
            Ok("/t: 52613349376 bytes trimmed".to_string())
        );
        assert_eq!(
            trim_said(
                1,
                "",
                "fstrim: /: the discard operation is not supported\n",
                limit
            ),
            Err("fstrim: /: the discard operation is not supported".to_string())
        );
        assert_eq!(
            trim_said(-1, "", "", limit),
            Err("fstrim did not finish within 5 minutes".to_string())
        );
        assert_eq!(
            trim_said(2, "", "", limit),
            Err("fstrim ended with 2 and said nothing".to_string())
        );
        assert_eq!(
            trim_json(&Ok("/: 1 GiB trimmed".into())),
            json!({ "ok": true, "said": "/: 1 GiB trimmed" })
        );
        assert_eq!(
            trim_json(&Err("busy".into())),
            json!({ "ok": false, "reason": "busy" })
        );
        // Docker Desktop's disk: its data root in a privileged helper with no network, as wsl-maintenance.ps1 trims it.
        assert_eq!(
            docker_trim_args().join(" "),
            "run --rm --privileged --network none -v /var/lib/docker:/t alpine:3 fstrim -v /t"
        );
    }

    #[test]
    fn sizes_read_as_docker_prints_them() {
        assert_eq!(human(462_000_000_000), "462.0 GB");
        assert_eq!(human(1_081_101_000_000), "1.1 TB");
        assert_eq!(human(999), "999 B");
        assert_eq!(
            sentence(&reading(TB, 46_000_000_000)),
            "46.0 GB of 1.0 TB left to write (4%)"
        );
    }

    /// The keeper holds the ballast by the same numbers (rootfs/intentic-engine, THE DISK'S BALLAST): read off its text,
    /// so the two cannot drift apart unseen.
    #[test]
    fn the_keeper_holds_the_ballast_by_these_numbers() {
        let keeper = include_str!("../../engine/rootfs/intentic-engine");
        let value = |name: &str| -> String {
            keeper
                .lines()
                .find_map(|line| line.trim().strip_prefix(&format!("{name}=")))
                .unwrap_or_else(|| panic!("the keeper no longer sets {name}"))
                .trim_matches('"')
                .to_string()
        };
        assert_eq!(value("BALLAST"), BALLAST_PATH);
        assert_eq!(value("DATA_ROOT"), DATA_ROOT);
        assert_eq!(value("BALLAST_PERCENT"), BALLAST_PERCENT.to_string());
        assert_eq!(
            value("BALLAST_MIN_KIB"),
            (BALLAST_MIN_MIB * 1024).to_string()
        );
        assert_eq!(
            value("BALLAST_MAX_KIB"),
            (BALLAST_MAX_MIB * 1024).to_string()
        );
        assert_eq!(value("LOW_BELOW_PERCENT"), LOW_BELOW_PERCENT.to_string());
        assert_eq!(
            value("CRITICAL_BELOW_PERCENT"),
            CRITICAL_BELOW_PERCENT.to_string()
        );
        assert_eq!(
            disk_script(),
            "df -Pk /var/lib/docker | tail -n 1; stat -c %s /var/lib/intentic-engine/ballast 2>/dev/null || echo 0"
        );
    }

    /// The keeper's own function, run on disks made of files: 8 MiB comes down to its limit, a smaller setting is
    /// somebody's own and stays, and what is no disk of WSL's is not touched.
    #[cfg(unix)]
    #[test]
    fn the_keeper_shortens_a_long_read_ahead_and_no_other() {
        let keeper = include_str!("../../engine/rootfs/intentic-engine");
        let from = keeper
            .find("READ_AHEAD_KIB=")
            .expect("the keeper no longer sets a read-ahead");
        let to = from + keeper[from..].find("\n}\n").expect("the function's end") + 3;
        let dir = std::env::temp_dir().join(format!("ic-read-ahead-{}", std::process::id()));
        let setting = |disk: &str| dir.join(disk).join("queue/read_ahead_kb");
        for (disk, kib) in [("sda", "8192"), ("sdb", "128"), ("loop0", "2560")] {
            std::fs::create_dir_all(dir.join(disk).join("queue")).unwrap();
            std::fs::write(setting(disk), format!("{kib}\n")).unwrap();
        }
        let script = format!(
            "set -eu\n{}\nBLOCK_DEVICES='{}'\nshort_read_ahead || true\n",
            &keeper[from..to],
            dir.display()
        );
        let ran = std::process::Command::new("sh")
            .arg("-c")
            .arg(script)
            .status()
            .unwrap();
        let after =
            ["sda", "sdb", "loop0"].map(|disk| std::fs::read_to_string(setting(disk)).unwrap());
        let _ = std::fs::remove_dir_all(&dir);
        assert!(ran.success());
        assert_eq!(
            after.map(|kib| kib.trim().to_string()),
            ["512", "128", "2560"]
        );
    }

    fn omen_drive(free: u64) -> crate::engine::host_disk::HostDisk {
        crate::engine::host_disk::HostDisk {
            drive: "C:\\".into(),
            free_bytes: free,
            total_bytes: 952_700_000_000,
            backing_path: r"C:\Users\radar\AppData\Local\Docker\wsl\disk\docker_data.vhdx".into(),
            backing_bytes: 320_130_000_000,
            sparse: Some(true),
        }
    }

    #[test]
    fn docker_desktops_disk_is_read_in_its_own_distro_without_a_ballast() {
        assert_eq!(
            docker_desktop_disk_script(),
            "d=/mnt/docker-desktop-disk; [ -d \"$d\" ] || d=/var/lib/docker; df -Pk \"$d\" | tail -n 1; echo 0"
        );
        // busybox's `df -Pk` in the docker-desktop distro, then the script's 0.
        let said = "/dev/sdd 1055762868 308281344 693771368  31% /mnt/docker-desktop-disk\n0\n";
        let reading = parse_reading(said).expect("a reading");
        assert_eq!(reading.ballast_bytes, 0);
        assert_eq!(reading.disk_available_bytes, 693_771_368 * 1024);
        // No ballast, so relief at full is only the prunes.
        assert_eq!(
            relief_for(Level::Full, reading.ballast_bytes),
            vec![Relief::BuildCache { all: true }, Relief::DanglingImages]
        );
    }

    #[test]
    fn the_drive_under_the_disk_has_a_level_of_its_own_and_the_worse_one_counts() {
        // omen, 2026-12-05 19:57 local: C: 30.2 GB free of 952.7 GB, Docker Desktop's disk 294 GB used inside, its VHDX
        // 320 GB on the drive. The engine-relative view sees 56 GB of 350 GB (16%): ok. The drive is at 3%: critical.
        let guest = Reading {
            engine: Kind::DockerDesktop,
            ..reading(1_055_762_868 * 1024, 1_055_762_868 * 1024 - 294_000_000_000)
        };
        let drive = omen_drive(30_200_000_000);
        let read = capped(guest, Some(&drive));
        assert_eq!(
            read.available_bytes,
            30_200_000_000 + (320_130_000_000 - 294_000_000_000)
        );
        assert_eq!(level_of(read.total_bytes, read.available_bytes), Level::Ok);
        assert_eq!(read.drive, Some((30_200_000_000, 952_700_000_000)));
        assert_eq!(level(&read), Level::Critical);
        assert!(read.limited_by_drive);
        let answer = reading_json(&read, 1, Some(&drive));
        assert_eq!(answer["engine"], "dockerDesktop");
        assert_eq!(answer["level"], "critical");
        assert_eq!(answer["limitedBy"], "drive");
        // The engine's own disk, off the guest's df alone: 762 GB of 1.08 TB left is ok, whatever the drive says.
        assert_eq!(disk_level(&read), Level::Ok);
        assert_eq!(answer["diskLevel"], "ok");
        assert_eq!(answer["host"]["sparse"], true);
        let unknown = crate::engine::host_disk::HostDisk {
            sparse: None,
            ..drive.clone()
        };
        assert!(reading_json(&read, 1, Some(&unknown))["host"]
            .get("sparse")
            .is_none());
        // The drive's own lines: low under 10% (95 GB), full under 10 GiB, the ballast's cap.
        assert_eq!(
            level(&capped(guest, Some(&omen_drive(90_000_000_000)))),
            Level::Low
        );
        assert_eq!(
            level(&capped(guest, Some(&omen_drive(5_000_000_000)))),
            Level::Full
        );
        assert_eq!(
            level(&capped(guest, Some(&omen_drive(200_000_000_000)))),
            Level::Ok
        );
        // Not on Windows, or no VHDX found: the disk's own level alone.
        assert_eq!(capped(guest, None).drive, None);
        assert_eq!(level(&capped(guest, None)), Level::Ok);
    }

    #[test]
    fn a_stopped_or_unreadable_disk_says_whose_it_is() {
        let stopped = unmeasured_json(&Seen::Stopped(Kind::DockerDesktop));
        assert_eq!(stopped["engine"], "dockerDesktop");
        assert_eq!(
            stopped["reason"],
            "Docker Desktop is not running, so nothing is writing to its disk."
        );
        let unreadable = unmeasured_json(&Seen::Unreadable(Kind::DockerDesktop, "EIO".into()));
        assert_eq!(unreadable["engine"], "dockerDesktop");
        assert_eq!(unreadable["state"], "unreadable");
    }
}
