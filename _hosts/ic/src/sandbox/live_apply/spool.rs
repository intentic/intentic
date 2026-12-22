//! Where one apply reads its layers: a folder under `~/.intentic`, removed when the apply ends.

use std::fs::File;
use std::path::Path;
use std::time::Duration;

const PREFIX: &str = "live-apply-";
/// Locked for as long as the apply lives: the OS lets it go when ic dies, however it dies.
const LOCK: &str = "lock";

/// How long a spool nothing writes to is left. An apply holds its layers for minutes.
const KEPT: Duration = Duration::from_secs(24 * 60 * 60);

pub struct Spool {
    // Dropped first: Windows removes no folder with an open file in it.
    _held: Option<File>,
    dir: tempfile::TempDir,
}

impl Spool {
    pub fn new_in(home: &Path) -> std::io::Result<Spool> {
        let dir = tempfile::Builder::new().prefix(PREFIX).tempdir_in(home)?;
        let held = File::create(dir.path().join(LOCK)).and_then(|file| {
            file.lock()?;
            Ok(file)
        });
        Ok(Spool {
            _held: held.ok(),
            dir,
        })
    }

    pub fn path(&self) -> &Path {
        self.dir.path()
    }
}

/// Remove the spools of applies that never ended (ic killed, the computer switched off): each holds whole layers, up to
/// gigabytes, and no later apply reads it. One whose apply still runs, on a computer that slept through it, is held.
/// Answers the bytes given back, or in a dry run about to be.
pub fn sweep(home: &Path, dry_run: bool) -> u64 {
    std::fs::read_dir(home)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| entry.file_name().to_string_lossy().starts_with(PREFIX))
        .map(|entry| entry.path())
        .filter(|path| path.is_dir() && !held(path))
        .filter(|path| crate::util::untouched_for(path).is_some_and(|age| age > KEPT))
        .map(|path| crate::util::reclaim(&path, dry_run))
        .sum()
}

/// Whether an apply holds the spool. One with no lock file was made before spools had them.
fn held(spool: &Path) -> bool {
    match File::open(spool.join(LOCK)) {
        Ok(file) => file.try_lock().is_err(),
        Err(error) => error.kind() != std::io::ErrorKind::NotFound,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The spool and what is in it, as if last written two days ago.
    fn age(spool: &Path) {
        let at = std::time::SystemTime::now() - Duration::from_secs(2 * 24 * 60 * 60);
        for entry in std::fs::read_dir(spool).unwrap().flatten() {
            File::open(entry.path()).unwrap().set_modified(at).unwrap();
        }
        File::open(spool).unwrap().set_modified(at).unwrap();
    }

    #[test]
    fn a_spool_a_killed_apply_left_goes_and_a_held_or_a_fresh_one_does_not() {
        let home = tempfile::tempdir().unwrap();
        let left = home.path().join("live-apply-Ab12");
        let fresh = home.path().join("live-apply-Cd34");
        let backups = home.path().join("backups");
        for dir in [&left, &fresh, &backups] {
            std::fs::create_dir(dir).unwrap();
            std::fs::write(dir.join("blob-0"), vec![0u8; 4096]).unwrap();
        }
        // The lock file of a process that died is there, with nobody's lock on it.
        std::fs::write(left.join(LOCK), "").unwrap();
        let running = Spool::new_in(home.path()).unwrap();
        std::fs::write(running.path().join("blob-0"), vec![0u8; 4096]).unwrap();
        for dir in [left.as_path(), running.path(), backups.as_path()] {
            age(dir);
        }

        assert_eq!(sweep(home.path(), true), 4096);
        assert!(left.exists(), "a dry run only counts");
        assert_eq!(sweep(home.path(), false), 4096);
        assert!(!left.exists());
        assert!(fresh.exists() && backups.exists() && running.path().exists());

        let path = running.path().to_path_buf();
        drop(running);
        assert!(!path.exists(), "an apply that ends takes its own");
    }
}
