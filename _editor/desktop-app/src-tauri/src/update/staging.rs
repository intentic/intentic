//! Where a verified download waits until it is installed: one file, named by its version, in the app's cache folder.

use std::io;
use std::path::{Path, PathBuf};

fn file_of(dir: &Path, version: &str) -> PathBuf {
    dir.join(format!("intentic-{version}"))
}

/// Put the download of `version` there, and take away whatever waited before it. Written beside and renamed into place,
/// so a file with a version's name is a whole one.
pub fn put(dir: &Path, version: &str, bytes: &[u8]) -> io::Result<PathBuf> {
    std::fs::create_dir_all(dir)?;
    let file = file_of(dir, version);
    let part = dir.join("intentic.part");
    std::fs::write(&part, bytes)
        .and_then(|()| std::fs::rename(&part, &file))
        .inspect_err(|_| {
            let _ = std::fs::remove_file(&part);
        })?;
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        if entry.path() != file {
            let _ = std::fs::remove_file(entry.path());
        }
    }
    Ok(file)
}

/// The download of `version` an earlier run of this app finished and never installed, if it still passes `verify`. One
/// that does not is taken away.
pub fn kept(
    dir: &Path,
    version: &str,
    verify: impl FnOnce(&[u8]) -> Result<(), String>,
) -> Option<PathBuf> {
    let file = file_of(dir, version);
    let bytes = std::fs::read(&file).ok()?;
    if let Err(reason) = verify(&bytes) {
        eprintln!("intentic: the kept download of v{version} is not used: {reason}");
        let _ = std::fs::remove_file(&file);
        return None;
    }
    Some(file)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A folder of its own under the system's temp folder, gone when dropped.
    struct Scratch(PathBuf);

    impl Scratch {
        fn new() -> Self {
            Self(std::env::temp_dir().join(format!("intentic-staging-{}", uuid::Uuid::new_v4())))
        }

        fn names(&self) -> Vec<String> {
            let mut names: Vec<String> = std::fs::read_dir(&self.0)
                .unwrap()
                .map(|entry| entry.unwrap().file_name().to_string_lossy().to_string())
                .collect();
            names.sort();
            names
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn is(expected: &'static [u8]) -> impl FnOnce(&[u8]) -> Result<(), String> {
        move |bytes| {
            (bytes == expected)
                .then_some(())
                .ok_or_else(|| "the signature does not match".to_string())
        }
    }

    #[test]
    fn a_download_survives_the_run_that_made_it_for_the_same_version_only() {
        let dir = Scratch::new();
        assert_eq!(kept(&dir.0, "1.2.3", is(b"one")), None);
        let file = put(&dir.0, "1.2.3", b"one").unwrap();
        assert_eq!(kept(&dir.0, "1.2.3", is(b"one")), Some(file));
        assert_eq!(kept(&dir.0, "1.2.4", is(b"one")), None);
    }

    #[test]
    fn a_kept_download_that_no_longer_verifies_is_taken_away() {
        let dir = Scratch::new();
        put(&dir.0, "1.2.3", b"tampered").unwrap();
        assert_eq!(kept(&dir.0, "1.2.3", is(b"one")), None);
        assert!(dir.names().is_empty());
    }

    /// The one before stays until the newer one is there: a download that fails leaves the offer it had.
    #[test]
    fn only_the_newest_download_waits() {
        let dir = Scratch::new();
        put(&dir.0, "1.2.3", b"one").unwrap();
        std::fs::write(dir.0.join("intentic.part"), b"cut sh").unwrap();
        put(&dir.0, "1.2.4", b"two").unwrap();
        assert_eq!(dir.names(), ["intentic-1.2.4"]);
        std::fs::create_dir(dir.0.join("intentic-1.2.5")).unwrap();
        assert!(put(&dir.0, "1.2.5", b"three").is_err());
        assert!(kept(&dir.0, "1.2.4", is(b"two")).is_some());
    }
}
