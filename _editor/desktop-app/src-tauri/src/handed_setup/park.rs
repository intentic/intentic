//! THE FILE A HANDED-OVER SETUP WAITS IN ACROSS A RESTART (`handed-setup.json`, the app's config folder): the one piece of
//! this app's state that has to outlive the process by design rather than by accident. Turning WSL2 on is the ordinary
//! first step of a Windows install, and it does nothing at all until the machine restarts.
//!
//! It holds only what is parked, and that is a secret: the setup's code, and an own-Cloudflare token. It is written before
//! Windows is asked for anything, and let go of before the run it was kept for starts, so a launch never finds a setup
//! that has already run.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::Handed;
use crate::setup_link::SetupArgs;
use crate::state::{read_json, write_json, SessionEnd};

const FILE: &str = "handed-setup.json";

/* A SETUP PARKED BY A RELEASE FROM BEFORE 2026-12-22, whose page wrote its own file: read once and taken into this one,
 * and removed only after that is safely written. `took` says which of them this file already holds, so a launch cut short
 * between the two writes, or an old file Windows would not let go of, never runs one setup twice.
 *
 * This goes, with `took`, once no install can still hold one. */
const OLD_FILE: &str = "resume-setup.json";

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Parked {
    pub args: SetupArgs,
    /// Unix seconds.
    pub saved_at: u64,
    /// Which way the session ended on this setup's behalf. A file from before 2026-09-15 has none: a restart was the only
    /// way there was.
    #[serde(default = "restart")]
    pub how: SessionEnd,
}

fn restart() -> SessionEnd {
    SessionEnd::Restart
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Kept<T> {
    #[serde(default = "Vec::new")]
    setups: Vec<T>,
    /// The `savedAt` of the old file whose setup was taken in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    took: Option<u64>,
}

pub struct ParkFile {
    path: PathBuf,
    old: PathBuf,
    took: Option<u64>,
}

/// Whether `path` is gone, taken away now if it was there.
fn gone(path: &Path) -> bool {
    match std::fs::remove_file(path) {
        Ok(()) => true,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => true,
        Err(error) => {
            eprintln!("intentic: could not remove {}: {error}", path.display());
            false
        }
    }
}

impl ParkFile {
    /// What was parked when the app last ran, whichever release parked it.
    pub fn load(dir: &Path) -> (ParkFile, Vec<Handed>) {
        let mut file = ParkFile {
            path: dir.join(FILE),
            old: dir.join(OLD_FILE),
            took: None,
        };
        let kept: Kept<Handed> = read_json(&file.path).unwrap_or(Kept {
            setups: Vec::new(),
            took: None,
        });
        file.took = kept.took;
        let mut setups: Vec<Handed> = kept.setups.into_iter().map(Handed::back).collect();
        if let Some(parked) = read_json::<Parked>(&file.old) {
            if file.took != Some(parked.saved_at) {
                // Parked by an older release installed over this one, after whatever this one had: the later one stands,
                // as a newer link takes the place of a parked setup.
                file.took = Some(parked.saved_at);
                setups = vec![Handed::of_parked(parked)];
            }
            file.save(&setups);
        }
        (file, setups)
    }

    /// What is parked now, written before the old file goes; with nothing parked, the old file goes before this one says
    /// so, so no moment between the two leaves a setup to be found again.
    pub fn save(&mut self, setups: &[Handed]) {
        let kept: Vec<&Handed> = setups
            .iter()
            .filter(|setup| setup.record.resume_on_launch)
            .collect();
        let nothing = kept.is_empty();
        if nothing && gone(&self.old) {
            self.took = None;
            if gone(&self.path) {
                return;
            }
        }
        let written = write_json(
            &self.path,
            &Kept {
                setups: kept,
                took: self.took,
            },
        );
        if written && !nothing && gone(&self.old) && self.took.is_some() {
            // Nothing is left for it to say, and the next write says so.
            self.took = None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Windows holding the old file open past the start of its setup's run: this file says it was taken, and the next
    /// launch leaves it alone.
    #[test]
    fn an_old_file_that_will_not_go_does_not_run_its_setup_twice() {
        let dir = std::env::temp_dir().join(format!("intentic-park-{}", uuid::Uuid::new_v4()));
        let old = dir.join(OLD_FILE);
        // A folder is the one thing `remove_file` takes for nobody.
        std::fs::create_dir_all(&old).unwrap();
        let mut file = ParkFile {
            path: dir.join(FILE),
            old: old.clone(),
            took: Some(1_790_000_000),
        };
        file.save(&[]);
        std::fs::remove_dir(&old).unwrap();
        let parked =
            r#"{"args":{"code":"old","sandboxId":"sbx"},"savedAt":1790000000,"how":"restart"}"#;
        std::fs::write(&old, parked).unwrap();
        assert!(ParkFile::load(&dir).1.is_empty());
        assert!(!old.exists());
        // One the older release parked since is another setup.
        std::fs::write(&old, parked.replace("1790000000", "1790000900")).unwrap();
        assert_eq!(ParkFile::load(&dir).1.len(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
