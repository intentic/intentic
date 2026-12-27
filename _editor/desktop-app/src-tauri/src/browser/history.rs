//! What the browser on this computer remembers of where the person went, in the shapes the editor's address bar reads
//! (`BrowsingHistory`, _shared/sandbox-contract/src/schemas/browsing.ts). One file on this computer, sent nowhere.

use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::{Mutex, PoisonError};

/// Pages kept; past it the ones least worth suggesting go.
const KEPT: usize = 5000;
const DAY_MS: f64 = 86_400_000.0;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Entry {
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    pub visits: u32,
    #[serde(default)]
    pub typed: u32,
    /// Milliseconds.
    pub last: u64,
}

#[derive(Debug, Default)]
pub struct History {
    file: Option<PathBuf>,
    entries: Vec<Entry>,
    /// Moves with every change: the cursor an answer carries.
    revision: u64,
    /// The revision the file holds.
    saved: u64,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Forget {
    Urls { urls: Vec<String> },
    Range { from: f64, to: f64 },
    All,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Shown {
    #[serde(flatten)]
    entry: Entry,
    frecency: f64,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Answer {
    profile: &'static str,
    cursor: String,
    full: bool,
    entries: Vec<Shown>,
    removed: Vec<String>,
    terms: Vec<String>,
    profiles: Vec<&'static str>,
}

/// Written beside and renamed over, so a stop half-way leaves the old one whole. One at a time: two of one file have the
/// one beside it between them, and whichever is renamed second finds it gone.
pub fn save(file: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    static ONE: Mutex<()> = Mutex::new(());
    let _one = ONE.lock().unwrap_or_else(PoisonError::into_inner);
    let next = file.with_extension("json.next");
    std::fs::write(&next, bytes)?;
    crate::state::rename_over(&next, file)
}

/// How much a page is worth suggesting: its visits, a typed one counting for three, worth less the longer ago the last was.
fn frecency(entry: &Entry, now: u64) -> f64 {
    let days = now.saturating_sub(entry.last) as f64 / DAY_MS;
    let recent = match days {
        d if d < 4.0 => 100.0,
        d if d < 14.0 => 70.0,
        d if d < 31.0 => 50.0,
        d if d < 90.0 => 30.0,
        _ => 10.0,
    };
    f64::from(entry.visits + entry.typed * 2) * recent
}

impl History {
    pub fn load(file: PathBuf) -> Self {
        let entries = std::fs::read(&file)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        History {
            file: Some(file),
            entries,
            revision: 1,
            saved: 1,
        }
    }

    fn changed(&mut self) {
        self.revision += 1;
    }

    /// What the file should hold and where, when it does not hold it yet: written by the caller, off the thread the pages
    /// speak on and with nothing locked. Taken as saved.
    pub fn unsaved(&mut self) -> Option<(PathBuf, Vec<u8>)> {
        if self.saved == self.revision {
            return None;
        }
        self.saved = self.revision;
        Some((self.file.clone()?, serde_json::to_vec(&self.entries).ok()?))
    }

    pub fn visited(&mut self, url: &str, typed: bool, now: u64) {
        match self.entries.iter_mut().find(|entry| entry.url == url) {
            Some(entry) => {
                entry.visits += 1;
                entry.typed += u32::from(typed);
                entry.last = now;
            }
            None => self.entries.push(Entry {
                url: url.to_string(),
                title: None,
                visits: 1,
                typed: u32::from(typed),
                last: now,
            }),
        }
        if self.entries.len() > KEPT {
            self.entries
                .sort_by(|a, b| frecency(b, now).total_cmp(&frecency(a, now)));
            // The page just visited is never the one dropped, however little it is worth yet.
            self.entries.retain({
                let mut place = 0;
                move |entry| {
                    place += 1;
                    place < KEPT || entry.url == url
                }
            });
        }
        self.changed();
    }

    pub fn titled(&mut self, url: &str, title: &str) {
        let Some(entry) = self.entries.iter_mut().find(|entry| entry.url == url) else {
            return;
        };
        if entry.title.as_deref() != Some(title) {
            entry.title = Some(title.to_string());
            self.changed();
        }
    }

    /// The addresses it knows no longer.
    pub fn forget(&mut self, what: &Forget) -> HashSet<String> {
        let (stay, gone): (Vec<Entry>, Vec<Entry>) = std::mem::take(&mut self.entries)
            .into_iter()
            .partition(|entry| match what {
                Forget::Urls { urls } => !urls.contains(&entry.url),
                Forget::Range { from, to } => !(*from..*to).contains(&(entry.last as f64)),
                Forget::All => false,
            });
        self.entries = stay;
        if !gone.is_empty() {
            self.changed();
        }
        gone.into_iter().map(|entry| entry.url).collect()
    }

    /// Each page it knows, and how often it was gone to.
    pub fn visits(&self) -> impl Iterator<Item = (&str, u32)> {
        self.entries
            .iter()
            .map(|entry| (entry.url.as_str(), entry.visits))
    }

    /// The sites it still knows a page of (icons.rs).
    pub fn sites(&self) -> HashSet<String> {
        self.entries
            .iter()
            .filter_map(|entry| super::icons::site_of(&entry.url))
            .collect()
    }

    /// The whole index, best first; nothing but the cursor to a reader that holds this revision already.
    pub fn answer(&self, since: Option<&str>, now: u64) -> Answer {
        let cursor = self.revision.to_string();
        let full = since != Some(cursor.as_str());
        let mut entries: Vec<Shown> = if full {
            self.entries
                .iter()
                .map(|entry| Shown {
                    frecency: frecency(entry, now),
                    entry: entry.clone(),
                })
                .collect()
        } else {
            Vec::new()
        };
        entries.sort_by(|a, b| {
            b.frecency
                .total_cmp(&a.frecency)
                .then(b.entry.last.cmp(&a.entry.last))
        });
        Answer {
            profile: "_own",
            cursor,
            full,
            entries,
            removed: Vec::new(),
            terms: Vec::new(),
            profiles: vec!["_own"],
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: u64 = 1_700_000_000_000;

    #[test]
    fn saves_of_one_file_at_once_all_reach_it() {
        let folder = std::env::temp_dir().join(format!("intentic-saves-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let file = folder.join("session.json");
        std::thread::scope(|scope| {
            for byte in *b"abcd" {
                let file = &file;
                scope.spawn(move || {
                    for _ in 0..100 {
                        save(file, &[byte; 4096]).unwrap();
                    }
                });
            }
        });
        let held = std::fs::read(&file).unwrap();
        assert_eq!(held, [held[0]; 4096], "one of them, whole");
        assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 1);
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_typed_page_outranks_one_only_followed_and_an_old_one_sinks() {
        let mut history = History::default();
        history.visited("https://old.test/", true, NOW - 200 * 86_400_000);
        history.visited("https://followed.test/", false, NOW);
        history.visited("https://typed.test/", true, NOW);
        history.titled("https://typed.test/", "Typed");
        let answer = history.answer(None, NOW);
        let urls: Vec<&str> = answer
            .entries
            .iter()
            .map(|shown| shown.entry.url.as_str())
            .collect();
        assert_eq!(
            urls,
            [
                "https://typed.test/",
                "https://followed.test/",
                "https://old.test/"
            ]
        );
        assert_eq!(answer.entries[0].entry.title.as_deref(), Some("Typed"));
    }

    #[test]
    fn a_reader_up_to_date_is_told_nothing_again() {
        let mut history = History::default();
        history.visited("https://a.test/", false, NOW);
        let cursor = history.answer(None, NOW).cursor;
        assert!(!history.answer(Some(&cursor), NOW).full);
        history.visited("https://a.test/", false, NOW);
        let next = history.answer(Some(&cursor), NOW);
        assert!(next.full);
        assert_eq!(next.entries[0].entry.visits, 2);
    }

    #[test]
    fn forgetting_takes_only_what_was_named() {
        let mut history = History::default();
        for (url, at) in [
            ("https://a.test/", 10),
            ("https://b.test/", 20),
            ("https://c.test/", 30),
        ] {
            history.visited(url, false, at);
        }
        assert_eq!(
            history.forget(&Forget::Range {
                from: 20.0,
                to: 30.0
            }),
            HashSet::from(["https://b.test/".to_string()])
        );
        assert_eq!(
            history.forget(&Forget::Urls {
                urls: vec!["https://a.test/".into(), "https://none.test/".into()]
            }),
            HashSet::from(["https://a.test/".to_string()])
        );
        assert_eq!(history.entries.len(), 1);
        assert_eq!(history.forget(&Forget::All).len(), 1);
    }

    #[test]
    fn it_is_there_after_a_restart() {
        let dir = std::env::temp_dir().join(format!("intentic-history-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("history.json");
        let mut history = History::load(file.clone());
        history.visited("https://a.test/", true, NOW);
        let (at, bytes) = history.unsaved().unwrap();
        save(&at, &bytes).unwrap();
        assert_eq!(history.unsaved(), None);
        assert_eq!(History::load(file).answer(None, NOW).entries.len(), 1);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
