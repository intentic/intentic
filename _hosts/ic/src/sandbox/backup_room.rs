use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
use std::time::Duration;

use crate::logfile::intentic_home;
use crate::util::human_bytes;

/* THE ROOM A BACKUP LEAVES (2026-12-15).

Backups used to stop only where the disk did: the daily round skipped a sandbox when Docker's disk was under 15 GiB,
measured once, before a run that could then write the whole of a sandbox, and a backup by hand or onto a drive was not
measured at all. A first backup of a large sandbox into ic's own folder took a computer's disk from comfortable to full,
the very disk its sandboxes write to. Now every backup or prune into a folder keeps a floor on the disk that folder is on:

- this computer's own disk (the one ic's home is on) keeps a tenth of itself free, 15 GiB at least: its sandboxes, Docker
  and its owner need it more than a backup does;
- another drive keeps 1 GiB, so restic stops on a clean line rather than at the last byte of a USB disk.

A run is not started within START_MARGIN of the floor, and a running one is read every EVERY (2 s) and stopped when it comes
down to the floor (backup.rs then clears what it wrote, which no snapshot holds). Inside WSL the distro's own disk is a
sparse virtual disk on a Windows drive that reports room the drive does not have, and the virtual disk only ever grows,
so a folder on it is measured on that drive (as checks::check_disk measures Docker's). A remote repository's room is its
host's to keep. */

const GIB: u64 = 1024 * 1024 * 1024;
/// This computer's own disk keeps this share of itself free, in percent...
const OWN_SHARE_PERCENT: u64 = 10;
/// ...and never less than this.
const OWN_MIN: u64 = 15 * GIB;
/// Another drive keeps only enough for restic to stop cleanly.
const DRIVE_MIN: u64 = GIB;
/// A run that would stop at the floor almost at once is not started.
const START_MARGIN: u64 = GIB;
/// How often a running backup's disk is read: restic writes a fast disk at hundreds of MB a second, so a run may pass
/// the floor by about this much of it before it is stopped.
const EVERY: Duration = Duration::from_secs(2);

/// The disk a folder's bytes land on: where it is mounted, and its free and whole size in bytes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Room {
    pub place: String,
    pub free: u64,
    pub total: u64,
}

/// The least a backup leaves free on a disk of `total` bytes: a tenth of this computer's own, 15 GiB at least; 1 GiB of
/// another drive. Pure.
pub fn floor_for(total: u64, own: bool) -> u64 {
    if own {
        (total / 100 * OWN_SHARE_PERCENT).max(OWN_MIN)
    } else {
        DRIVE_MIN
    }
}

/// Why a backup should not start on `room`, if it should not: it is already within START_MARGIN of `floor`. Pure.
pub fn short_before(room: &Room, floor: u64, own: bool) -> Option<String> {
    (room.free < floor.saturating_add(START_MARGIN)).then(|| {
        format!(
            "{} has {} free, and a backup leaves at least {} there{}",
            room.place,
            human_bytes(room.free),
            human_bytes(floor),
            if own {
                " (a tenth of this computer's disk, kept for its sandboxes and its owner)"
            } else {
                ""
            }
        )
    })
}

/// `df -Pk`'s data line read: its size and room in KiB, made bytes, and its mount point. Pure.
pub fn parse_df(out: &str) -> Option<Room> {
    let line = out.lines().nth(1)?;
    let fields: Vec<&str> = line.split_whitespace().collect();
    let total: u64 = fields.get(1)?.parse().ok()?;
    let free: u64 = fields.get(3)?.parse().ok()?;
    let place = fields.get(5..)?.join(" ");
    (!place.is_empty()).then_some(Room {
        place,
        free: free.saturating_mul(1024),
        total: total.saturating_mul(1024),
    })
}

/// Where `path`'s room is read: the path itself, or inside WSL, for a path on the distro's own virtual disk, the Windows
/// drive that disk is kept on. Pure.
pub fn measured_at(path: &Path, wsl: bool, windows_drive: &Path) -> PathBuf {
    if wsl && !path.starts_with("/mnt/") {
        windows_drive.to_path_buf()
    } else {
        path.to_path_buf()
    }
}

/// The nearest folder of `path` that exists: a repository made on the first run is measured where it will be.
fn existing(path: &Path) -> Option<&Path> {
    path.ancestors().find(|ancestor| ancestor.is_dir())
}

#[cfg(unix)]
pub fn room_of(path: &Path) -> Option<Room> {
    let drive = Path::new("/mnt/c");
    let wsl = crate::sandbox::fix::host::inside_wsl(
        &std::fs::read_to_string("/proc/version").unwrap_or_default(),
    ) && drive.is_dir();
    let at = measured_at(existing(path)?, wsl, drive);
    crate::docker::run_bounded(
        "df",
        &["-Pk", &at.to_string_lossy()],
        Duration::from_secs(10),
    )
    .ok()
    .filter(|ran| ran.code == Some(0))
    .and_then(|ran| parse_df(&ran.stdout))
}

#[cfg(windows)]
pub fn room_of(path: &Path) -> Option<Room> {
    let prefix = existing(path)?.components().next()?;
    let root = format!("{}\\", prefix.as_os_str().to_string_lossy());
    let (free, total) = crate::checks::windows_room_of(&root)?;
    Some(Room {
        place: root,
        free,
        total,
    })
}

/// The room under `folder` and the floor a backup keeps there, with whether it is this computer's own disk. None when
/// the disk does not say: then nothing is refused or watched, as before.
pub fn floor_of(folder: &Path) -> Option<(Room, u64, bool)> {
    // How full the disk is that a test's computer lies on says nothing about it.
    #[cfg(test)]
    crate::world::home().map_or(Some(()), |_| None)?;
    let room = room_of(folder)?;
    let own = room_of(&intentic_home()).is_some_and(|home| home.place == room.place);
    let floor = floor_for(room.total, own);
    Some((room, floor, own))
}

/// Why a backup into `folder` should not start now, if it should not.
pub fn short_now(folder: &Path) -> Option<String> {
    let (room, floor, own) = floor_of(folder)?;
    short_before(&room, floor, own)
}

/// What stopped a watched run: the place and the floor it came down to.
pub struct Tripped {
    pub place: String,
    pub floor: u64,
}

/// A running backup's disk, read every EVERY until it is finished; the worker removed when the disk comes down to the
/// floor.
pub struct Guard {
    stop: Option<mpsc::Sender<()>>,
    thread: Option<std::thread::JoinHandle<()>>,
    tripped: Arc<AtomicBool>,
    place: String,
    floor: u64,
}

impl Guard {
    /// Watches `folder`'s disk for the worker named `worker`; None when the disk does not say.
    pub fn start(worker: &str, folder: &Path) -> Option<Guard> {
        let (room, floor, _) = floor_of(folder)?;
        let (stop, stopped) = mpsc::channel::<()>();
        let tripped = Arc::new(AtomicBool::new(false));
        let thread = {
            let (tripped, worker, folder) =
                (tripped.clone(), worker.to_string(), folder.to_path_buf());
            std::thread::spawn(move || {
                while let Err(mpsc::RecvTimeoutError::Timeout) = stopped.recv_timeout(EVERY) {
                    if room_of(&folder).is_some_and(|room| room.free < floor) {
                        tripped.store(true, Ordering::SeqCst);
                        crate::docker::quiet(&["rm", "-f", &worker]);
                        return;
                    }
                }
            })
        };
        Some(Guard {
            stop: Some(stop),
            thread: Some(thread),
            tripped,
            place: room.place,
            floor,
        })
    }

    /// Stops watching. Some when it was the disk that stopped the run.
    pub fn finish(mut self) -> Option<Tripped> {
        self.end();
        self.tripped.load(Ordering::SeqCst).then(|| Tripped {
            place: std::mem::take(&mut self.place),
            floor: self.floor,
        })
    }

    fn end(&mut self) {
        drop(self.stop.take());
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

impl Drop for Guard {
    fn drop(&mut self) {
        self.end();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn this_computers_disk_keeps_a_tenth_and_15_gib_at_least_another_drive_one() {
        assert_eq!(floor_for(1000 * GIB, true), 100 * GIB);
        assert_eq!(floor_for(100 * GIB, true), 15 * GIB);
        assert_eq!(floor_for(1000 * GIB, false), GIB);
    }

    #[test]
    fn a_run_is_not_started_within_a_gib_of_the_floor() {
        let room = |free| Room {
            place: "/mnt/c".into(),
            free,
            total: 500 * GIB,
        };
        assert!(short_before(&room(100 * GIB), 50 * GIB, true).is_none());
        let said = short_before(&room(50 * GIB + GIB / 2), 50 * GIB, true).unwrap();
        assert!(said.starts_with("/mnt/c has "), "{said}");
        assert!(said.contains("a tenth of this computer's disk"), "{said}");
        let drive = short_before(&room(GIB), GIB, false).unwrap();
        assert!(!drive.contains("a tenth"), "{drive}");
    }

    #[test]
    fn df_is_read_for_size_room_and_mount_point() {
        let out = "Filesystem     1024-blocks      Used Available Capacity Mounted on\nC:\\            999511548 700000000 299511548      71% /mnt/c\n";
        assert_eq!(
            parse_df(out),
            Some(Room {
                place: "/mnt/c".into(),
                free: 299_511_548 * 1024,
                total: 999_511_548 * 1024
            })
        );
        let spaced = "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sdb1 100 50 50 50% /media/my drive\n";
        assert_eq!(parse_df(spaced).unwrap().place, "/media/my drive");
        assert_eq!(parse_df("Filesystem\n"), None);
    }

    #[test]
    fn inside_wsl_the_distros_own_disk_is_measured_on_the_windows_drive_under_it() {
        let drive = Path::new("/mnt/c");
        let home = Path::new("/home/me/.intentic/backups/s/repo");
        assert_eq!(measured_at(home, true, drive), drive);
        assert_eq!(measured_at(home, false, drive), home);
        let usb = Path::new("/mnt/e/intentic-backups");
        assert_eq!(measured_at(usb, true, drive), usb);
    }
}
