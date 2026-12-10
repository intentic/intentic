//! WHAT EACH SANDBOX USES (2026-12-09), the listing's `usage` (`DeviceSandboxSchema`): the memory its container holds now
//! and the bytes its volumes take on the engine's disk, which is what a move carries. The Devices page's placement board
//! reads them to say whether a sandbox fits another computer before it is dropped there.
//!
//! Memory is read in the exec the listing already makes into every running sandbox for its swap bounds
//! (containment.rs). Volumes are slow: Docker sizes them by walking every file (`docker system df -v`, a minute to more
//! than ten on rog), so the listing never waits for one. It reads the last measurement of the engine's disk
//! (disk_consumers.rs, the same one `ic engine disk --consumers` keeps), says when it was made (`measuredAt`), and when
//! that one is older than [`MAX_AGE_MS`] starts a new one in the background (`ic sandbox measure-usage`, hidden), which the
//! next listing reads. A lock beside the kept file holds back a second while one runs, and for [`RETRY_MS`] after one
//! that failed or never finished. Only the side that keeps a sandbox here starts one: on a Windows PC, ic on Windows and
//! ic in WSL both list the one engine, and one measurement of it is enough.

use std::path::Path;

use serde_json::{json, Map, Value};

use crate::engine::disk_consumers::{self, Breakdown};

/// A measurement older than this is made again, in the background: the machine agent's own age for what takes the disk
/// (`CONSUMERS_STALE_MS`, host-reserve.ts). Volumes grow by builds and checkouts, over hours.
pub const MAX_AGE_MS: u64 = 6 * 60 * 60_000;
/// A measurement started this long ago that has not cleared its lock failed or was cut short: the next listing may start
/// another. Above Docker's own thirty minutes (disk_consumers.rs), and long enough that a disk too busy to size every
/// volume is not kept busy half the time.
pub const RETRY_MS: u64 = 3 * 60 * 60_000;

/// Whether a listing at `now` should start a measurement: none is running or failed within [`RETRY_MS`] (`lock_started`),
/// and the kept one is missing, older than [`MAX_AGE_MS`], or from before volumes were summed. Pure.
pub fn measure_due(kept: Option<&Breakdown>, lock_started: Option<u64>, now: u64) -> bool {
    if lock_started.is_some_and(|started| now.saturating_sub(started) < RETRY_MS) {
        return false;
    }
    match kept {
        None => true,
        Some(kept) => !disk_consumers::fresh(kept, now, MAX_AGE_MS / 60_000),
    }
}

/// The row's `usage`: the memory read inside it (running rows only), and what its volumes held at the kept
/// measurement with when that was. None when there is neither. Pure.
pub fn usage_json(slug: &str, memory: Option<u64>, kept: Option<&Breakdown>) -> Option<Value> {
    let mut usage = Map::new();
    if let Some(memory) = memory {
        usage.insert("memoryBytes".into(), json!(memory));
    }
    if let Some((bytes, at)) = kept
        .and_then(|kept| disk_consumers::volume_bytes_of(kept, slug).map(|bytes| (bytes, kept.at)))
    {
        usage.insert("diskBytes".into(), json!(bytes));
        usage.insert("measuredAt".into(), json!(at));
    }
    (!usage.is_empty()).then_some(Value::Object(usage))
}

/// When the lock at `path` says its measurement started: its content, else its file's age; None when there is none.
fn lock_started(path: &Path) -> Option<u64> {
    let text = std::fs::read_to_string(path).ok()?;
    text.trim().parse::<u64>().ok().or_else(|| {
        let modified = std::fs::metadata(path).ok()?.modified().ok()?;
        let since = modified.duration_since(std::time::UNIX_EPOCH).ok()?;
        Some(since.as_millis() as u64)
    })
}

/// Takes the lock for a measurement starting at `now`: a stale one is cleared first, and a lock another listing took
/// a moment ago wins. False when it is held.
fn take_lock(path: &Path, now: u64) -> bool {
    if lock_started(path).is_some_and(|started| now.saturating_sub(started) >= RETRY_MS) {
        let _ = std::fs::remove_file(path);
    }
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let Ok(mut file) = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
    else {
        return false;
    };
    use std::io::Write;
    file.write_all(now.to_string().as_bytes()).is_ok()
}

/// `ic sandbox measure-usage`, detached from this run: no window, no console of ours, nothing of ours to hold open, and
/// its own process group, so neither a person's Ctrl+C nor the machine agent's end of this listing stops it.
fn spawn_measurement() -> bool {
    let Ok(exe) = std::env::current_exe() else {
        return false;
    };
    let mut command = std::process::Command::new(exe);
    command
        .args(["sandbox", "measure-usage"])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // As engine/windows.rs starts the keeper: a console of its own with no window, in a new process group.
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        command.creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP);
        if let Some(root) = std::env::var_os("SystemRoot") {
            command.current_dir(root);
        }
    }
    command.spawn().is_ok()
}

/// What the listing reads once: the kept measurement, after starting a new one in the background when it is due and
/// `keeps_any` (a sandbox listed here is this side's own).
pub fn kept_for_listing(keeps_any: bool) -> Option<Breakdown> {
    let kept = disk_consumers::kept();
    let now = super::now_ms();
    if keeps_any {
        if let Some(lock) = disk_consumers::lock_path() {
            if measure_due(kept.as_ref(), lock_started(&lock), now)
                && take_lock(&lock, now)
                && !spawn_measurement()
            {
                let _ = std::fs::remove_file(&lock);
            }
        }
    }
    kept
}

/// `ic sandbox measure-usage`: measures what takes the engine's disk, unless a measurement young enough is kept, and keeps
/// it for the listings after. Clears the lock when it worked; one that failed leaves it, so the next try waits
/// [`RETRY_MS`].
pub fn measure() -> crate::util::Result<()> {
    let measured = disk_consumers::current(MAX_AGE_MS / 60_000, false);
    match measured {
        Ok(_) => {
            if let Some(lock) = disk_consumers::lock_path() {
                let _ = std::fs::remove_file(lock);
            }
            Ok(())
        }
        Err(why) => Err(crate::util::Fail(why)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::disk_consumers::{Owner, OwnerTotal, Totals};

    const HOUR: u64 = 60 * 60_000;

    fn kept(at: u64, volume_bytes: Option<u64>) -> Breakdown {
        Breakdown {
            at,
            consumers: Vec::new(),
            totals: Totals::default(),
            owners: vec![OwnerTotal {
                owner: Owner::Sandbox("work".to_string()),
                bytes: 90,
                volume_bytes,
            }],
        }
    }

    #[test]
    fn a_measurement_is_started_when_the_kept_one_is_missing_old_or_from_before_volumes() {
        let now = 100 * HOUR;
        assert!(measure_due(None, None, now));
        assert!(!measure_due(Some(&kept(now - HOUR, Some(80))), None, now));
        assert!(measure_due(
            Some(&kept(now - 7 * HOUR, Some(80))),
            None,
            now
        ));
        assert!(measure_due(Some(&kept(now - HOUR, None)), None, now));
    }

    #[test]
    fn one_running_or_failed_lately_holds_back_the_next_until_its_retry() {
        let now = 100 * HOUR;
        // Running for a minute: the listing does not start a second.
        assert!(!measure_due(None, Some(now - 60_000), now));
        // Failed or cut short two hours ago: still waiting.
        assert!(!measure_due(None, Some(now - 2 * HOUR), now));
        // Past the retry: another may start.
        assert!(measure_due(None, Some(now - RETRY_MS), now));
    }

    #[test]
    fn the_rows_usage_is_its_memory_and_its_volumes_at_the_kept_measurement() {
        let measured = kept(42, Some(80));
        assert_eq!(
            usage_json("work", Some(7), Some(&measured)),
            Some(json!({ "memoryBytes": 7, "diskBytes": 80, "measuredAt": 42 }))
        );
        // A stopped sandbox: its disk alone.
        assert_eq!(
            usage_json("work", None, Some(&measured)),
            Some(json!({ "diskBytes": 80, "measuredAt": 42 }))
        );
        // Made since the measurement: its memory alone, never a disk of zero.
        assert_eq!(
            usage_json("new", Some(7), Some(&measured)),
            Some(json!({ "memoryBytes": 7 }))
        );
        assert_eq!(usage_json("new", None, Some(&measured)), None);
        assert_eq!(usage_json("work", None, None), None);
    }

    #[test]
    fn the_lock_is_taken_once_and_a_stale_one_is_taken_over() {
        let dir = tempfile::tempdir().expect("a temp dir");
        let lock = dir.path().join("engine").join("disk-consumers.measuring");
        let now = 100 * HOUR;
        assert!(take_lock(&lock, now));
        assert_eq!(lock_started(&lock), Some(now));
        // Another listing a moment later finds it held.
        assert!(!take_lock(&lock, now + 1));
        // Past the retry, the stale lock is cleared and taken again.
        assert!(take_lock(&lock, now + RETRY_MS));
        assert_eq!(lock_started(&lock), Some(now + RETRY_MS));
    }
}
