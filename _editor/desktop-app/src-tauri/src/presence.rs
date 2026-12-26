//! WHICH SANDBOXES ARE AWAKE, CARRIED FROM THE WORKSPACE TO THIS COMPUTER'S RAIL (2026-12-21).
//!
//! Only the workspace's page can ask a sandbox anything: a local window's page reaches loopback and this app, and every
//! sandbox's daemon refuses its origin. Its rail lists the same sandboxes all the same, and until this it drew them bare,
//! so a press on This computer took every awake dot and every count off the rail. The platform's list, which that window
//! does get, says which sandboxes sleep but not which are awake, working or waiting for the reader.
//!
//! The workspace says how each stands whenever that changes (`intentic://presence`, the web's desktopPresence.ts); kept
//! here for as long as this run lasts, it is what a local window reads as it starts ([`local_presence`], before its first
//! screen) and hears from then on ([`EVENT`]). While a local window is on screen the workspace's page goes on reading
//! behind it, because the app tells it so (shown.rs `mirrored`). Never written to disk: how a sandbox stood when the app
//! last ran says nothing about now.

use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Url};

use crate::setup_link::is_sandbox_id;
use crate::windows::WORKSPACE;

/// What every local window hears the whole list as.
pub const EVENT: &str = "desktop://presence";

/// How one sandbox stands, as the workspace's rail draws it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Presence {
    pub id: String,
    /// The web's sandboxPresence.ts `SandboxPresence` (`awake`, `working`, `asleep`…). A word rather than an enum, so one
    /// a later workspace adds reaches the page, which draws nothing for a word it does not know.
    pub presence: String,
    /// How many cards wait for the reader there; absent until it has answered once.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub needs_you: Option<u32>,
    /// How many of its agents work, as its last answer said.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub working: Option<u32>,
}

/// The most rows one link carries, as the roster's (setup_link.rs `ROSTER_MAX`).
const MOST: usize = 200;

fn is_presence(row: &Presence) -> bool {
    is_sandbox_id(&row.id)
        && (1..=16).contains(&row.presence.len())
        && row.presence.bytes().all(|byte| byte.is_ascii_lowercase())
}

/// `presence`'s `list`, a JSON array of [`Presence`]: a row out of shape is dropped alone, since the rest are still true
/// of their own sandboxes; anything else that is no such list is no link. Pure.
pub(crate) fn list_of(json: &str) -> Option<Vec<Presence>> {
    let rows: Vec<serde_json::Value> = serde_json::from_str(json).ok()?;
    if rows.len() > MOST {
        return None;
    }
    Some(
        rows.into_iter()
            .filter_map(|row| serde_json::from_value(row).ok())
            .filter(is_presence)
            .collect(),
    )
}

static HELD: Mutex<Vec<Presence>> = Mutex::new(Vec::new());

/// The web's word for a sandbox its page has read nothing of yet: every one of them, for the moments after it loads.
const UNKNOWN: &str = "unknown";

/// `told` kept in `held`'s place; whether that changed anything. A row that says nothing is known yet leaves what was
/// held of that sandbox standing, or a workspace loading again would blink every dot off This computer's rail. Pure.
fn take(held: &mut Vec<Presence>, told: Vec<Presence>) -> bool {
    let next: Vec<Presence> = told
        .into_iter()
        .map(|row| match held.iter().find(|was| was.id == row.id) {
            Some(was) if row.presence == UNKNOWN => was.clone(),
            _ => row,
        })
        .collect();
    let changed = *held != next;
    *held = next;
    changed
}

/// The workspace's word on every sandbox it lists (windows/links.rs): kept, and every local window told.
pub(crate) fn heard(app: &AppHandle, told: Vec<Presence>) {
    let now = {
        let mut held = HELD.lock().unwrap();
        if !take(&mut held, told) {
            return;
        }
        held.clone()
    };
    let _ = app.emit(EVENT, now);
    crate::seams::browser().sandboxes_changed(app);
}

/// The page `label` started loading `url`. In the workspace's place, a page that is not the workspace's (the offline page,
/// the machine face) reads none of the account's sandboxes, so what the last one said is nobody's word any more. The
/// workspace loading again keeps it: the new page says its own within seconds, and dropping it would blink every dot.
pub(crate) fn page_loading(app: &AppHandle, label: &str, url: &Url, workspace: &Url) {
    if label == WORKSPACE && url.origin() != workspace.origin() {
        heard(app, Vec::new());
    }
}

/// How the account's sandboxes stand, as the workspace last said: read by a local window as it starts.
#[tauri::command]
pub fn local_presence() -> Vec<Presence> {
    HELD.lock().unwrap().clone()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(id: &str, presence: &str) -> Presence {
        Presence {
            id: id.into(),
            presence: presence.into(),
            needs_you: None,
            working: None,
        }
    }

    #[test]
    fn a_list_keeps_the_rows_it_can_read() {
        assert_eq!(
            list_of(
                r#"[{"id":"a1","presence":"working","needsYou":2,"working":1},{"id":"../b","presence":"awake"},{"id":"c3"},{"id":"d4","presence":"Not A Word"},{"id":"e5","presence":"asleep"}]"#
            ),
            Some(vec![
                Presence {
                    needs_you: Some(2),
                    working: Some(1),
                    ..row("a1", "working")
                },
                row("e5", "asleep"),
            ])
        );
        assert_eq!(list_of("[]"), Some(vec![]));
        assert_eq!(list_of("{}"), None, "not a list");
        let many = serde_json::to_string(&vec![row("a", "awake"); MOST + 1]).unwrap();
        assert_eq!(list_of(&many), None, "more than any switcher lists");
    }

    /// A word a later workspace adds is the page's to draw or not, never the app's to refuse.
    #[test]
    fn a_word_this_build_does_not_know_still_reaches_the_page() {
        assert_eq!(
            list_of(r#"[{"id":"a1","presence":"dreaming"}]"#),
            Some(vec![row("a1", "dreaming")])
        );
    }

    #[test]
    fn a_page_reads_the_names_the_web_gives_them() {
        let written = serde_json::to_value(Presence {
            needs_you: Some(3),
            ..row("a1", "awake")
        })
        .unwrap();
        assert_eq!(
            written,
            serde_json::json!({ "id": "a1", "presence": "awake", "needsYou": 3 })
        );
    }

    #[test]
    fn the_same_list_again_is_no_news() {
        let mut held = Vec::new();
        assert!(take(&mut held, vec![row("a1", "awake")]));
        assert!(!take(&mut held, vec![row("a1", "awake")]));
        assert!(take(&mut held, vec![row("a1", "asleep")]));
        assert_eq!(held, vec![row("a1", "asleep")]);
    }

    /// The workspace loaded again: nothing read yet, which takes no dot off a rail that is up.
    #[test]
    fn a_sandbox_not_read_yet_keeps_what_was_said_of_it() {
        let mut held = vec![row("a1", "awake"), row("b2", "asleep")];
        assert!(take(
            &mut held,
            vec![row("a1", "unknown"), row("c3", "unknown")]
        ));
        assert_eq!(held, vec![row("a1", "awake"), row("c3", "unknown")]);
        assert!(!take(
            &mut held,
            vec![row("a1", "unknown"), row("c3", "unknown")]
        ));
    }
}
