//! THE APPS OF THE PINNED SANDBOXES (pinned.rs), WHICH A NEW TAB OFFERS (2026-12-25). Only a page of the editor's can ask a
//! sandbox what is installed in it and what of that runs, so one says it for each (`intentic://apps`, the web's
//! desktopApps.ts), as it says how they stand (presence.rs). Kept on disk: a new tab opened before that page is up has them
//! where they were. The bar over an app's own window says from here what else that app is opened with (programs.rs).

use super::editor::retell;
use super::programs;
use crate::setup_link::apps::Installed;
use crate::setup_link::is_sandbox_id;
use crate::state::{read_json, write_json};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{LazyLock, Mutex};
use tauri::{AppHandle, Manager};

pub(super) type Apps = BTreeMap<String, Vec<Installed>>;

const FILE: &str = "pinned-apps.json";

static HELD: LazyLock<Mutex<Option<Apps>>> = LazyLock::new(Mutex::default);

fn file(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|dir| dir.join(FILE))
}

/// `work` on what is held, which says whether it changed any of it and it is to be written.
fn change(app: &AppHandle, work: impl FnOnce(&mut Apps) -> bool) -> bool {
    let mut held = HELD.lock().unwrap();
    let apps = held.get_or_insert_with(|| {
        let kept: Option<Apps> = file(app).and_then(|path| read_json(&path));
        kept.unwrap_or_default()
    });
    let is_changed = work(apps);
    if is_changed {
        if let Some(path) = file(app) {
            write_json(&path, apps);
        }
    }
    is_changed
}

/// `look` at what each pinned sandbox has, as last said: with nothing else held, since it waits for whoever writes it.
pub(super) fn read<T>(app: &AppHandle, look: impl FnOnce(&Apps) -> T) -> Option<T> {
    let mut seen = None;
    change(app, |held| {
        seen = Some(look(held));
        false
    });
    seen
}

/// All of that.
pub(super) fn all(app: &AppHandle) -> Apps {
    read(app, Apps::clone).unwrap_or_default()
}

/// The editor's word on what `sandbox` has (windows/links.rs): kept while it is pinned, and every strip told.
pub(crate) fn heard(app: &AppHandle, sandbox: &str, told: Vec<Installed>) {
    if !is_sandbox_id(sandbox) || !super::pinned::standing(app).iter().any(|id| id == sandbox) {
        return;
    }
    let is_news = change(app, |held| {
        if held.get(sandbox) == Some(&told) {
            return false;
        }
        held.insert(sandbox.to_string(), told);
        true
    });
    if is_news {
        retell(app);
        programs::retell(app);
    }
}

/// Only the sandboxes in `pinned` keep theirs; nobody's once nobody is signed in.
pub(crate) fn keep_only(app: &AppHandle, pinned: &[String]) {
    change(app, |held| {
        let before = held.len();
        held.retain(|id, _| pinned.contains(id));
        held.len() != before
    });
}
