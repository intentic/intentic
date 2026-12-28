//! THE FILES THIS COMPUTER HAD (2026-12-28). Until then Intentic OS had This computer to go into, the app's own window on
//! `~/intentic/local`, and whatever somebody put there is seen by no sandbox. It moves into Downloads, which the sandbox the
//! PC came with has too, and a notification leads to it. Nothing is copied or deleted, and a folder that is in sync with a
//! sandbox stays where it is.

use crate::setup_link::{NoticeArgs, NoticeKind};
use crate::state::AppState;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

/// What it is called in Downloads.
const NAME: &str = "Files from This computer";

/// Looks for any, off the launch's thread: on nearly every launch there are none, and nothing more is asked.
pub(super) fn start(app: &AppHandle) {
    let folder = app.state::<AppState>().default_home().to_path_buf();
    if is_empty(&folder) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        // Which folders are in sync is the machine agent's to say. While it says nothing, the next launch asks again.
        let Some(report) = crate::bindings::refresh(&app) else {
            return;
        };
        let mut held = in_sync(&report);
        held.extend(crate::folder_setup::on_their_way(&app));
        if held.iter().any(|other| overlap(&folder, other)) {
            return;
        }
        let Ok(downloads) = app.path().download_dir() else {
            return;
        };
        match hand_over(&folder, &downloads) {
            Ok(there) => crate::notice::show(&app, notice(&there)),
            Err(error) => eprintln!(
                "intentic: {} could not be moved to Downloads and stays: {error}",
                folder.display()
            ),
        }
    });
}

/// Whether there is nothing in `folder`, or no such folder.
fn is_empty(folder: &Path) -> bool {
    std::fs::read_dir(folder).map_or(true, |mut entries| entries.next().is_none())
}

/// Every folder of this PC the machine agent's report has in sync, whatever with. Pure.
fn in_sync(report: &serde_json::Value) -> Vec<PathBuf> {
    let pairings = report["sync"]["pairings"].as_array().into_iter().flatten();
    pairings
        .filter_map(|pairing| pairing["localDir"].as_str().map(PathBuf::from))
        .collect()
}

/// Whether one is the other, or in it: by where they are, since `/home` is a link there.
fn overlap(one: &Path, other: &Path) -> bool {
    let real = |path: &Path| std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let (one, other) = (real(one), real(other));
    one.starts_with(&other) || other.starts_with(&one)
}

/// `folder` goes into `downloads` under [`NAME`], or that with a number, and an empty one is left in its place: where it is now.
fn hand_over(folder: &Path, downloads: &Path) -> std::io::Result<PathBuf> {
    std::fs::create_dir_all(downloads)?;
    let there = crate::browser::downloads::free_name(downloads, Path::new(NAME), Path::exists);
    std::fs::rename(folder, &there)?;
    // The app's window is made on it still.
    let _ = std::fs::create_dir(folder);
    Ok(there)
}

/// Pure.
fn notice(there: &Path) -> NoticeArgs {
    NoticeArgs {
        key: "os-left-behind".to_string(),
        kind: NoticeKind::Finished,
        title: "Your files from This computer are in Downloads".to_string(),
        body: Some("Your PC's own sandbox can open them there.".to_string()),
        path: Some(format!("{}{}", crate::notice::FILE, there.display())),
        silent: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("intentic-left-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("local")).unwrap();
        dir
    }

    #[test]
    fn what_was_there_is_in_downloads_and_nothing_is_written_over() {
        let dir = scratch();
        let (folder, downloads) = (dir.join("local"), dir.join("Downloads"));
        assert!(is_empty(&folder) && is_empty(&dir.join("none")));
        std::fs::write(folder.join("notes.md"), "mine").unwrap();
        assert!(!is_empty(&folder));

        let there = hand_over(&folder, &downloads).unwrap();
        assert_eq!(there, downloads.join("Files from This computer"));
        let kept = |at: &Path| std::fs::read_to_string(at.join("notes.md")).unwrap();
        assert_eq!(kept(&there), "mine");
        assert!(folder.is_dir() && is_empty(&folder));

        std::fs::write(folder.join("notes.md"), "later").unwrap();
        let next = hand_over(&folder, &downloads).unwrap();
        assert_eq!(next, downloads.join("Files from This computer (1)"));
        assert_eq!((kept(&there), kept(&next)), ("mine".into(), "later".into()));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_folder_in_sync_stays_whether_it_is_this_one_in_it_or_around_it() {
        let dir = scratch();
        let folder = dir.join("local");
        std::fs::create_dir(folder.join("site")).unwrap();
        for held in [folder.clone(), folder.join("site"), dir.clone()] {
            assert!(overlap(&folder, &held), "{}", held.display());
        }
        assert!(!overlap(&folder, &dir.join("local-notes")));
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&dir, dir.with_extension("link")).unwrap();
            assert!(overlap(&folder, &dir.with_extension("link").join("local")));
            std::fs::remove_file(dir.with_extension("link")).unwrap();
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn every_pairing_of_the_agents_counts_and_no_agent_means_none() {
        let report = serde_json::json!({ "sync": { "pairings": [
            { "mode": "sync", "localDir": "/home/ada/site", "remoteDir": "/work/site" },
            { "mode": "mirror", "localDir": "/home/ada/all" },
            { "mode": "mirror" },
        ] } });
        assert_eq!(
            in_sync(&report),
            [Path::new("/home/ada/site"), Path::new("/home/ada/all")]
        );
        assert!(in_sync(&serde_json::json!({})).is_empty());
    }
}
