//! THE FOLDERS OF THE SANDBOX THIS COMPUTER CAME WITH (own_sandbox.rs), WHICH A NEW TAB OFFERS (2026-12-29). On Intentic OS they
//! are where the person's files are, and they were only to be found inside that sandbox's tab, in place of what was open there.
//! Only a page of the editor's can list them, so one says them (`intentic://folders`, the web's desktopFolders.ts), as it says
//! the apps of the pinned sandboxes (pinned_apps.rs), and they are kept on disk as those are. Each opens in the one tab that
//! sandbox's files have (editor.rs `is_files`).

use super::editor::retell;
use crate::own_sandbox;
use crate::setup_link::folders::Folder;
use crate::state::{read_json, write_json};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::{LazyLock, Mutex};
use tauri::{AppHandle, Manager};

const FILE: &str = "own-folders.json";

/// What was last said, and of which sandbox: another person who signs in here has none of it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
struct Told {
    sandbox: String,
    folders: Vec<Folder>,
}

static HELD: LazyLock<Mutex<Option<Option<Told>>>> = LazyLock::new(Mutex::default);

fn file(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|dir| dir.join(FILE))
}

/// `work` on what is held, which is read off the disk the first time it is asked for.
fn with<T>(app: &AppHandle, work: impl FnOnce(&mut Option<Told>) -> T) -> T {
    let mut held = HELD.lock().unwrap();
    work(held.get_or_insert_with(|| file(app).and_then(|path| read_json(&path))))
}

/// The folders of sandbox `id`, where it was ever asked for them: none in it is an answer too.
pub(super) fn of(app: &AppHandle, id: &str) -> Option<Vec<Folder>> {
    with(app, |held| {
        let told = held.as_ref().filter(|told| told.sandbox == id)?;
        Some(told.folders.clone())
    })
}

/// The editor's word on the folders of `sandbox` (windows/links.rs): kept where that is this computer's own, and every strip
/// told.
pub(crate) fn heard(app: &AppHandle, sandbox: &str, folders: Vec<Folder>) {
    if own_sandbox::own(app).is_none_or(|own| own.id != sandbox) {
        return;
    }
    let told = Told {
        sandbox: sandbox.to_string(),
        folders,
    };
    let is_news = with(app, |held| {
        if held.as_ref() == Some(&told) {
            return false;
        }
        if let Some(path) = file(app) {
            write_json(&path, &told);
        }
        *held = Some(told);
        true
    });
    if is_news {
        retell(app);
    }
}

/// Nobody is signed in: nobody's folders are named on this computer.
pub(crate) fn forget(app: &AppHandle) {
    with(app, |held| *held = None);
    if let Some(path) = file(app) {
        let _ = std::fs::remove_file(path);
    }
}
