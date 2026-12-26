//! THE APPS OF THE PINNED SANDBOXES (pinned.rs), WHICH A NEW TAB OFFERS (2026-12-25). Only a page of the editor's can ask a
//! sandbox what is installed in it and what of that runs, so one says it for each (`intentic://apps`, the web's
//! desktopApps.ts), as it says how they stand (presence.rs). Kept on disk: a new tab opened before that page is up has them
//! where they were.

use super::editor::retell;
use crate::setup_link::{is_roster_image, is_sandbox_id};
use crate::state::{read_json, write_json};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{LazyLock, Mutex};
use tauri::{AppHandle, Manager};

/// What an app is known by at a glance: its picture, or its first letter on its colour.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Mark {
    pub color: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
    /// The letter is dark: white would not read on that colour.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub dark: bool,
}

/// One app of a sandbox's, as a new tab draws it and opens it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Installed {
    /// What the sandbox opens it by.
    pub key: String,
    pub name: String,
    pub mark: Mark,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub running: bool,
    /// Which screen of the sandbox's it is to open on, where that is not the sandbox's to pick.
    #[serde(default, rename = "where", skip_serializing_if = "Option::is_none")]
    pub on: Option<String>,
}

pub(super) type Apps = BTreeMap<String, Vec<Installed>>;

/// The most one link says of a sandbox: more than a row of icons is any use for.
const MOST: usize = 48;

/// Whether `app` is in the shape the sandbox contract gives it (schemas/native-apps.ts). Pure.
fn is_app(app: &Installed) -> bool {
    let is_key = (1..=300).contains(&app.key.len())
        && app
            .key
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._@:+-".contains(&byte));
    let is_color = app
        .mark
        .color
        .strip_prefix('#')
        .is_some_and(|hex| hex.len() == 6 && hex.bytes().all(|byte| byte.is_ascii_hexdigit()));
    let is_place = |on: &str| matches!(on, "desktop" | "screen");
    is_key
        && is_color
        && (1..=200).contains(&app.name.len())
        && app.on.as_deref().is_none_or(is_place)
}

/// `apps`' `list`, a JSON array of [`Installed`]: one out of shape is dropped alone, and a picture out of shape leaves the
/// letter. Pure.
pub(crate) fn list_of(json: &str) -> Option<Vec<Installed>> {
    let rows: Vec<serde_json::Value> = serde_json::from_str(json).ok()?;
    let apps = rows
        .into_iter()
        .filter_map(|row| serde_json::from_value::<Installed>(row).ok())
        .filter(is_app)
        .map(|mut app| {
            app.mark.image = app.mark.image.filter(|image| is_roster_image(image));
            app
        });
    Some(apps.take(MOST).collect())
}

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

/// What each pinned sandbox has, as last said.
pub(super) fn all(app: &AppHandle) -> Apps {
    let mut apps = Apps::default();
    change(app, |held| {
        apps.clone_from(held);
        false
    });
    apps
}

/// The editor's word on what `sandbox` has (windows/links.rs): kept while it is pinned, and every strip told.
pub(crate) fn heard(app: &AppHandle, sandbox: &str, told: Vec<Installed>) {
    if !is_sandbox_id(sandbox) || !super::pinned::ids(app).iter().any(|id| id == sandbox) {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_list_keeps_the_apps_it_can_read_and_draws_a_letter_for_a_picture_it_cannot() {
        let told = r##"[
            {"key":"debian:gimp","name":"GIMP","mark":{"color":"#5c5543","image":"data:image/png;base64,AA=="},"running":true},
            {"key":"debian:code","name":"Code","mark":{"color":"#0078d4","image":"https://a.test/x.png","dark":true},"where":"desktop"},
            {"key":"debian:../x","name":"X","mark":{"color":"#000000"}},
            {"key":"debian:y","name":"Y","mark":{"color":"red"}},
            {"key":"debian:z","name":"Z","mark":{"color":"#000000"},"where":"moon"},
            {"name":"nothing"}
        ]"##;
        let apps = list_of(told).unwrap();
        assert_eq!(
            serde_json::to_value(&apps).unwrap(),
            serde_json::json!([
                {"key":"debian:gimp","name":"GIMP","mark":{"color":"#5c5543","image":"data:image/png;base64,AA=="},"running":true},
                {"key":"debian:code","name":"Code","mark":{"color":"#0078d4","dark":true},"where":"desktop"},
            ])
        );
        assert_eq!(list_of("{}"), None, "not a list");
        let many = serde_json::to_string(&vec![&apps[1]; MOST + 1]).unwrap();
        assert_eq!(list_of(&many).unwrap().len(), MOST);
    }
}
