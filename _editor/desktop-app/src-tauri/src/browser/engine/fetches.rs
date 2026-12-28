//! WHAT THE ENGINE FETCHES on Intentic OS, where it does not see the person's Downloads (container.rs): it writes each into a
//! folder of its own, and the app puts it where it belongs once it is whole.
//!
//! It never writes among the person's files, then, where a link it left could lead whatever reads there to anywhere else.
//! Nor does it say what one is called or where one goes: it is told a name that means nothing, and only a plain file gets
//! out, not to be run.

use super::super::downloads::State;
use super::super::Browser;
use super::container;
use std::collections::HashMap;
use std::fs;
use std::io;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

/// What is on its way, by where the engine writes it: where it goes.
pub(super) type Fetches = HashMap<PathBuf, PathBuf>;

/// Where the engine writes them.
pub(super) fn folder(app: &AppHandle) -> PathBuf {
    let profile = &app.state::<Browser>().profile;
    profile.with_file_name("engine-fetched")
}

/// Where the engine is to write what goes to `file`.
pub(super) fn to(app: &AppHandle, file: PathBuf) -> PathBuf {
    if !container::is_wanted() {
        return file;
    }
    let at = folder(app).join(uuid::Uuid::new_v4().to_string());
    let engine = &app.state::<Browser>().engine;
    engine.fetches().insert(at.clone(), file);
    at
}

/// Where the engine writes what goes to `file`, for telling it which one is meant.
pub(super) fn of(app: &AppHandle, file: &Path) -> Option<PathBuf> {
    if !container::is_wanted() {
        return Some(file.to_path_buf());
    }
    let engine = &app.state::<Browser>().engine;
    let at = engine
        .fetches()
        .iter()
        .find(|(_, to)| *to == file)?
        .0
        .clone();
    Some(at)
}

/// The engine says it is so far with what it writes at `at`: which file that is, and how far that one is. None where it was
/// told of no such file.
pub(super) fn heard(app: &AppHandle, at: PathBuf, state: State) -> Option<(PathBuf, State)> {
    if !container::is_wanted() {
        return Some((at, state));
    }
    let engine = &app.state::<Browser>().engine;
    if state == State::Going {
        let file = engine.fetches().get(&at)?.clone();
        return Some((file, state));
    }
    let file = engine.fetches().remove(&at)?;
    if state != State::Done {
        return Some((file, state));
    }
    let through = container::lent(app).join(at.file_name()?);
    match settle(&at, &through, &file) {
        Ok(()) => Some((file, state)),
        Err(error) => {
            eprintln!("intentic: a download could not be put where it goes: {error}");
            Some((file, State::Failed))
        }
    }
}

/// What the engine left at `at` becomes `file`, by way of `through`, where the engine can change nothing: looked at any
/// sooner, it could be another thing by the time it is moved. What is no file stays there, and goes with the next start.
fn settle(at: &Path, through: &Path, file: &Path) -> io::Result<()> {
    fs::rename(at, through)?;
    if !fs::symlink_metadata(through)?.is_file() {
        return Err(io::Error::other("it is no file"));
    }
    fs::set_permissions(through, fs::Permissions::from_mode(0o644))?;
    // The folder of the downloads may be on another disk.
    fs::rename(through, file)
        .or_else(|_| fs::copy(through, file).and_then(|_| fs::remove_file(through)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_download_is_put_in_its_place_and_a_link_or_a_folder_is_not() {
        let base = std::env::temp_dir().join(format!("fetches-{}", uuid::Uuid::new_v4()));
        let (fetched, lent, kept) = (base.join("fetched"), base.join("lent"), base.join("kept"));
        for folder in [&fetched, &lent, &kept] {
            fs::create_dir_all(folder).unwrap();
        }
        let secret = base.join("secret");
        fs::write(&secret, "s").unwrap();
        let settled = |name: &str| {
            let to = kept.join(name);
            settle(&fetched.join(name), &lent.join(name), &to).map(|()| to)
        };

        fs::write(fetched.join("a"), "1").unwrap();
        fs::set_permissions(fetched.join("a"), fs::Permissions::from_mode(0o4755)).unwrap();
        let a = settled("a").unwrap();
        assert_eq!(fs::read_to_string(&a).unwrap(), "1");
        assert_eq!(
            fs::metadata(&a).unwrap().permissions().mode() & 0o7777,
            0o644
        );

        std::os::unix::fs::symlink(&secret, fetched.join("link")).unwrap();
        fs::create_dir(fetched.join("folder")).unwrap();
        for never in ["link", "folder", "nothing"] {
            assert!(settled(never).is_err(), "{never}");
            assert!(fs::symlink_metadata(kept.join(never)).is_err(), "{never}");
        }
        assert_eq!(fs::read_to_string(&secret).unwrap(), "s");
        fs::remove_dir_all(&base).unwrap();
    }
}
