//! WHAT AGENTS DID IN THIS BROWSER, one line per call, for the list in the Agents card: whose agent, what it did, on which
//! site, and whether it was let. The file server says each as the call ends (`_devices/host-agents`, browser/activity.ts),
//! and what of a call may be read back is decided there. The person's own browsing is never in it: nothing here listens to a
//! page.

use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::path::PathBuf;

/// The newest this many are kept: a few days of an agent's work, never a history.
const KEPT: usize = 200;

/// The longest any part of a line may be; what an agent gives a call can be any length.
const LONGEST: usize = 80;

/// One call, as the card shows it. The words around it are the card's, in the person's language.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Done {
    /// Epoch milliseconds.
    at: u64,
    /// Whose agent: what the person calls the sandbox, or the harness on this computer.
    by: String,
    tool: String,
    /// The one thing about it worth reading back: a button's name, a file, an account.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    what: Option<String>,
    /// The site's origin, and the account it was signed in with there, as that was called then (accounts.rs `said`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    site: Option<String>,
    ok: bool,
}

fn short(text: String) -> String {
    text.chars()
        .filter(|char| !char.is_control())
        .take(LONGEST)
        .collect()
}

impl Done {
    pub fn new(
        at: u64,
        by: String,
        tool: String,
        what: Option<String>,
        site: Option<String>,
        ok: bool,
    ) -> Self {
        Done {
            at,
            by: short(by),
            tool: short(tool),
            what: what.map(short).filter(|what| !what.is_empty()),
            site: site.and_then(|site| {
                let (address, account) = site.split_once(" #").unzip();
                let origin = super::address::origin(address.unwrap_or(&site))?;
                Some(account.map_or(origin.clone(), |account| {
                    format!("{origin} #{}", short(account.into()))
                }))
            }),
            ok,
        }
    }
}

/// Newest first.
pub struct Activity {
    file: PathBuf,
    done: VecDeque<Done>,
    unsaved: bool,
}

impl Activity {
    /// What is in `file`; nothing where it cannot be read.
    pub fn load(file: PathBuf) -> Self {
        let done = super::history::read(&file).unwrap_or_default();
        Activity {
            file,
            done,
            unsaved: false,
        }
    }

    pub fn add(&mut self, done: Done) {
        self.done.push_front(done);
        self.done.truncate(KEPT);
        self.unsaved = true;
    }

    pub fn clear(&mut self) {
        self.done.clear();
        self.unsaved = true;
    }

    pub fn shown(&self) -> Vec<Done> {
        self.done.iter().cloned().collect()
    }

    /// What the file should hold and where, when it does not hold it yet. Taken as saved.
    pub fn unsaved(&mut self) -> Option<(PathBuf, Vec<u8>)> {
        std::mem::take(&mut self.unsaved)
            .then(|| serde_json::to_vec(&self.done).ok())
            .flatten()
            .map(|bytes| (self.file.clone(), bytes))
    }

    /// The file does not hold it after all.
    pub fn not_saved(&mut self) {
        self.unsaved = true;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn done(at: u64) -> Done {
        Done::new(
            at,
            "My sandbox".into(),
            "click".into(),
            Some("Star".into()),
            Some("https://github.com/intentic/x?token=1".into()),
            true,
        )
    }

    #[test]
    fn keeps_the_newest_and_reads_them_back() {
        let folder = std::env::temp_dir().join(format!("intentic-activity-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let file = folder.join("activity.json");
        let mut activity = Activity::load(file.clone());
        assert!(activity.unsaved().is_none());
        for at in 0..(KEPT as u64 + 5) {
            activity.add(done(at));
        }
        let shown = activity.shown();
        assert_eq!((shown.len(), shown[0].at), (KEPT, KEPT as u64 + 4));
        let (to, bytes) = activity.unsaved().unwrap();
        std::fs::write(to, bytes).unwrap();
        assert!(activity.unsaved().is_none());
        assert_eq!(Activity::load(file).shown(), shown);
        activity.clear();
        assert!(activity.shown().is_empty() && activity.unsaved().is_some());
        std::fs::remove_dir_all(&folder).unwrap();
    }

    /// A line says the site and never the page, and nothing an agent wrote takes the card over.
    #[test]
    fn a_line_is_short_and_names_the_site_alone() {
        let said = serde_json::to_value(done(1)).unwrap();
        assert_eq!(
            said,
            serde_json::json!({
                "at": 1, "by": "My sandbox", "tool": "click", "what": "Star", "site": "https://github.com", "ok": true
            })
        );
        let long = Done::new(
            1,
            "x".repeat(500),
            "open".into(),
            Some("\n".into()),
            None,
            true,
        );
        assert_eq!((long.by.len(), long.what), (LONGEST, None));
        let site = Some("https://github.com/x #3 Work".into());
        let work = Done::new(1, "x".into(), "open".into(), None, site, true);
        assert_eq!(work.site.as_deref(), Some("https://github.com #3 Work"));
    }
}
