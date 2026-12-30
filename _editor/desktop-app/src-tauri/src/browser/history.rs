//! What the browser on this computer remembers of where the person went, in the shapes the editor's address bar and its
//! history read (`BrowsingHistory`, _shared/sandbox-contract/src/schemas/browsing.ts). One file on this computer, sent
//! nowhere.
//!
//! A page is one entry with the times it was gone to, so each day has what was seen on it, also where that was seen again
//! since. Whoever reads it holds a copy and is told only what changed: a new tab, the +, the address bar and the history
//! all ask, most of them at every press.

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

/// Pages kept; past it the ones least worth suggesting go.
const KEPT: usize = 10_000;
/// How many go at once then: finding them takes a look at every page, which not each new one is to cost.
const LET_GO: usize = 500;
/// The times kept of one page, the newest.
const TIMES: usize = 60;
/// Gone to again within this, it is the same visit still.
const SAME_VISIT_MS: u64 = 10 * 60 * 1000;
/// Pages it no longer has that a reader can be told of; one that missed more is told everything.
const GONE_TOLD: usize = 1000;
/// It is written no more often than this: a page is gone to every few seconds, and all of it is one file.
const WRITTEN_EVERY_MS: u64 = 20_000;
const DAY_MS: u64 = 86_400_000;

#[derive(Debug, Clone, Default, PartialEq)]
struct Page {
    title: Option<String>,
    visits: u32,
    typed: u32,
    /// Milliseconds, oldest first; never empty.
    times: Vec<u64>,
    /// The revision it changed at last.
    changed: u64,
}

impl Page {
    fn last(&self) -> u64 {
        self.times.last().copied().unwrap_or_default()
    }

    /// How much it is worth suggesting: its visits, a typed one counting for three, worth less the longer ago the last was.
    fn frecency(&self, now: u64) -> f64 {
        let recent = match now.saturating_sub(self.last()) / DAY_MS {
            0..4 => 100.0,
            4..14 => 70.0,
            14..31 => 50.0,
            31..90 => 30.0,
            _ => 10.0,
        };
        f64::from(self.visits + self.typed * 2) * recent
    }
}

#[derive(Debug, Default)]
pub struct History {
    file: Option<PathBuf>,
    pages: HashMap<String, Page>,
    /// Moves with every change: the cursor an answer carries. It begins at the time, so a cursor of another run of the app
    /// is of no revision of this one's.
    revision: u64,
    /// The pages it no longer has, and since which revision.
    gone: VecDeque<(u64, String)>,
    /// A reader of an older revision than this may have missed one that went.
    knows_from: u64,
    /// The revision the file holds, and when it was written.
    saved: u64,
    written: u64,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Forget {
    Urls { urls: Vec<String> },
    Range { from: f64, to: f64 },
    All,
}

/// A page as the file has it.
#[derive(Deserialize)]
struct Kept {
    url: String,
    #[serde(default)]
    title: Option<String>,
    visits: u32,
    #[serde(default)]
    typed: u32,
    last: u64,
    /// None in a file from before they were kept.
    #[serde(default)]
    times: Vec<u64>,
}

/// The same as it is written, there and in an answer, which says what it is worth as well.
#[derive(Debug, Serialize)]
struct Shown<'a> {
    url: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<&'a str>,
    visits: u32,
    typed: u32,
    last: u64,
    /// Only where that is not all of them.
    #[serde(skip_serializing_if = "is_one")]
    times: &'a [u64],
    #[serde(skip_serializing_if = "Option::is_none")]
    frecency: Option<f64>,
}

fn is_one(times: &[u64]) -> bool {
    times.len() < 2
}

impl<'a> Shown<'a> {
    fn of(url: &'a str, page: &'a Page, frecency: Option<f64>) -> Self {
        Shown {
            url,
            title: page.title.as_deref(),
            visits: page.visits,
            typed: page.typed,
            last: page.last(),
            times: &page.times,
            frecency,
        }
    }
}

#[derive(Debug, Serialize)]
pub struct Answer<'a> {
    profile: &'static str,
    cursor: String,
    full: bool,
    entries: Vec<Shown<'a>>,
    removed: Vec<&'a str>,
    terms: [&'static str; 0],
    profiles: [&'static str; 1],
}

/// Written beside and renamed over, so a stop half-way leaves the old one whole, and so does a power cut: a disk may have the new
/// one's name before what is in it, so that goes there first. One at a time: two of one file have the one beside it between
/// them, and whichever is renamed second finds it gone.
pub fn save(file: &Path, bytes: &[u8]) -> std::io::Result<()> {
    static ONE: Mutex<()> = Mutex::new(());
    let _one = ONE.lock().unwrap_or_else(PoisonError::into_inner);
    let next = file.with_extension("json.next");
    let mut new = std::fs::File::create(&next)?;
    new.write_all(bytes)?;
    new.sync_all()?;
    drop(new);
    crate::state::rename_over(&next, file)
}

/// What is in `file`, or none where there is none. One that is of no use is given another name: whoever asked writes a new
/// one in its place.
pub fn read<T: DeserializeOwned>(file: &Path) -> Option<T> {
    read_or(file, |_| ())
}

/// The same. Of one that is of no use, `lost` hears what the other name has at its end.
pub fn read_or<T: DeserializeOwned>(file: &Path, lost: impl FnOnce(&str)) -> Option<T> {
    let mut read = std::fs::read(file);
    // allow(product-polling): nothing says when a disk that failed a read does not any more, and it ends after a second
    for _ in 0..5 {
        if read.as_ref().map_or_else(is_none, |_| true) {
            break;
        }
        std::thread::sleep(Duration::from_millis(200));
        read = std::fs::read(file);
    }
    let error = match read.map(|bytes| serde_json::from_slice(&bytes)) {
        Ok(Ok(value)) => return Some(value),
        Ok(Err(error)) => error.into(),
        Err(error) if is_none(&error) => return None,
        Err(error) => error,
    };
    let ending = format!("unreadable-{}", super::now());
    let aside = file.with_extension(format!("json.{ending}"));
    let done = std::fs::rename(file, &aside);
    let (file, aside) = (file.display(), aside.display());
    eprintln!("intentic: {file} is of no use ({error}), so it is {aside} now: {done:?}");
    lost(&ending);
    None
}

fn is_none(error: &std::io::Error) -> bool {
    error.kind() == std::io::ErrorKind::NotFound
}

impl History {
    pub fn load(file: PathBuf, now: u64) -> Self {
        let kept: Vec<Kept> = read(&file).unwrap_or_default();
        let page = |kept: Kept| {
            let page = Page {
                title: kept.title,
                visits: kept.visits,
                typed: kept.typed,
                times: if kept.times.is_empty() {
                    vec![kept.last]
                } else {
                    kept.times
                },
                changed: now,
            };
            (kept.url, page)
        };
        History {
            file: Some(file),
            pages: kept.into_iter().map(page).collect(),
            revision: now,
            knows_from: now,
            saved: now,
            ..History::default()
        }
    }

    fn changed(&mut self) -> u64 {
        self.revision += 1;
        self.revision
    }

    /// What the file should hold and where, when it does not hold it yet: written by the caller, off the thread the pages
    /// speak on and with nothing locked. Taken as saved. Nothing where it was written a moment ago, unless it is `due`
    /// whatever the time, as at the app's end.
    pub fn unsaved(&mut self, now: u64, due: bool) -> Option<(PathBuf, Vec<u8>)> {
        if self.saved == self.revision || (!due && self.is_early(now)) {
            return None;
        }
        (self.saved, self.written) = (self.revision, now);
        let pages: Vec<Shown> = self
            .pages
            .iter()
            .map(|(url, page)| Shown::of(url, page, None))
            .collect();
        Some((self.file.clone()?, serde_json::to_vec(&pages).ok()?))
    }

    /// The file does not hold it after all.
    pub fn not_saved(&mut self) {
        self.saved = 0;
    }

    /// Whether it has something to write and was written too short a while ago.
    pub fn waits(&self, now: u64) -> bool {
        self.saved != self.revision && self.is_early(now)
    }

    fn is_early(&self, now: u64) -> bool {
        now.saturating_sub(self.written) < WRITTEN_EVERY_MS
    }

    pub fn visited(&mut self, url: &str, typed: bool, at: u64) {
        let changed = self.changed();
        let page = self.pages.entry(url.to_string()).or_default();
        let at = at.max(page.last());
        match page.times.last_mut() {
            Some(last) if at - *last < SAME_VISIT_MS => *last = at,
            _ => page.times.push(at),
        }
        if page.times.len() > TIMES {
            page.times.remove(0);
        }
        page.visits += 1;
        page.typed += u32::from(typed);
        page.changed = changed;
        if self.pages.len() > KEPT {
            self.let_go(url, at);
        }
    }

    /// The pages worth least go, but never the one just visited, however little it is worth yet.
    fn let_go(&mut self, visited: &str, now: u64) {
        let mut worth: Vec<(f64, u64, &String)> = self
            .pages
            .iter()
            .filter(|(url, _)| *url != visited)
            .map(|(url, page)| (page.frecency(now), page.last(), url))
            .collect();
        worth.sort_unstable_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
        let least: Vec<String> = worth
            .into_iter()
            .take(LET_GO)
            .map(|(_, _, url)| url.clone())
            .collect();
        self.remove(least);
    }

    fn remove(&mut self, urls: Vec<String>) {
        let revision = self.changed();
        for url in urls {
            self.pages.remove(&url);
            self.gone.push_back((revision, url));
        }
        while self.gone.len() > GONE_TOLD {
            if let Some((since, _)) = self.gone.pop_front() {
                self.knows_from = since;
            }
        }
    }

    pub fn titled(&mut self, url: &str, title: &str) {
        let Some(page) = self.pages.get_mut(url) else {
            return;
        };
        if page.title.as_deref() != Some(title) {
            self.revision += 1;
            page.title = Some(title.to_string());
            page.changed = self.revision;
        }
    }

    /// The addresses it knows no longer. Of a stretch of time only the visits in it go, and a page with none other.
    pub fn forget(&mut self, what: &Forget) -> HashSet<String> {
        let gone: Vec<String> = match what {
            Forget::Urls { urls } => urls
                .iter()
                .collect::<HashSet<_>>()
                .into_iter()
                .filter(|url| self.pages.contains_key(*url))
                .cloned()
                .collect(),
            Forget::All => self.pages.keys().cloned().collect(),
            Forget::Range { from, to } => self.without(&(*from..*to)),
        };
        if !gone.is_empty() {
            self.remove(gone.clone());
        }
        gone.into_iter().collect()
    }

    /// Takes the visits in `stretch` off every page; the pages that leaves with none.
    fn without(&mut self, stretch: &std::ops::Range<f64>) -> Vec<String> {
        let changed = self.changed();
        let mut gone = Vec::new();
        for (url, page) in &mut self.pages {
            let had = page.times.len();
            let is_in = |at: &u64| stretch.contains(&(*at as f64));
            if page.times.iter().all(is_in) {
                gone.push(url.clone());
                continue;
            }
            page.times.retain(|at| !is_in(at));
            let less = u32::try_from(had - page.times.len()).unwrap_or(u32::MAX);
            if less > 0 {
                page.visits = page.visits.saturating_sub(less).max(1);
                page.typed = page.typed.min(page.visits);
                page.changed = changed;
            }
        }
        gone
    }

    /// Each page it knows, and how often it was gone to.
    pub fn visits(&self) -> impl Iterator<Item = (&str, u32)> {
        self.pages
            .iter()
            .map(|(url, page)| (url.as_str(), page.visits))
    }

    /// The sites it still knows a page of (icons.rs).
    pub fn sites(&self) -> HashSet<String> {
        self.pages
            .keys()
            .filter_map(|url| super::icons::site_of(url))
            .collect()
    }

    /// What changed since the revision a reader holds: all of it, best first, where that is none of these, or from another
    /// day, since what a page is worth goes down by the day.
    pub fn answer(&self, since: Option<&str>, now: u64) -> Answer<'_> {
        let day = now / DAY_MS;
        let known = since
            .and_then(|cursor| cursor.split_once('.'))
            .and_then(|(of, revision)| Some((of.parse().ok()?, revision.parse().ok()?)))
            .filter(|(of, revision): &(u64, u64)| *of == day && *revision >= self.knows_from)
            .map(|(_, revision)| revision);
        let mut entries: Vec<Shown> = self
            .pages
            .iter()
            .filter(|(_, page)| known.is_none_or(|known| page.changed > known))
            .map(|(url, page)| Shown::of(url, page, Some(page.frecency(now))))
            .collect();
        entries.sort_unstable_by(|a, b| {
            let worth = |shown: &Shown| shown.frecency.unwrap_or_default();
            worth(b).total_cmp(&worth(a)).then(b.last.cmp(&a.last))
        });
        let removed = known.map_or_else(Vec::new, |known| {
            self.gone
                .iter()
                .filter(|(since, _)| *since > known)
                .map(|(_, url)| url.as_str())
                .collect()
        });
        Answer {
            profile: "_own",
            cursor: format!("{day}.{}", self.revision),
            full: known.is_none(),
            entries,
            removed,
            terms: [],
            profiles: ["_own"],
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: u64 = 1_700_000_000_000;

    fn urls(answer: &Answer) -> Vec<String> {
        answer
            .entries
            .iter()
            .map(|shown| shown.url.to_string())
            .collect()
    }

    fn times(history: &History, url: &str) -> Vec<u64> {
        history
            .pages
            .get(url)
            .map_or_else(Vec::new, |page| page.times.clone())
    }

    #[test]
    fn what_is_of_no_use_is_never_written_over() {
        let folder = std::env::temp_dir().join(format!("intentic-reads-{}", std::process::id()));
        std::fs::create_dir_all(folder.join("c.json")).unwrap();
        std::fs::write(folder.join("a.json"), "[1]").unwrap();
        std::fs::write(folder.join("b.json"), "[1").unwrap();
        let mut lost = Vec::new();
        for name in ["a.json", "b.json", "c.json", "d.json"] {
            let is: Option<Vec<u8>> = read_or(&folder.join(name), |ending| {
                lost.push(folder.join(format!("{name}.{ending}")));
            });
            assert_eq!(is, (name == "a.json").then(|| vec![1]), "{name}");
        }
        assert_eq!(std::fs::read(&lost[0]).unwrap(), b"[1");
        assert!(lost.len() == 2 && lost[1].is_dir());
        assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 3);
        std::fs::remove_dir_all(folder).unwrap();
    }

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
        history.visited("https://old.test/", true, NOW - 200 * DAY_MS);
        history.visited("https://followed.test/", false, NOW);
        history.visited("https://typed.test/", true, NOW);
        history.titled("https://typed.test/", "Typed");
        let answer = history.answer(None, NOW);
        assert_eq!(
            urls(&answer),
            [
                "https://typed.test/",
                "https://followed.test/",
                "https://old.test/"
            ]
        );
        assert_eq!(answer.entries[0].title, Some("Typed"));
    }

    #[test]
    fn a_page_keeps_every_day_it_was_seen_on() {
        let mut history = History::default();
        let url = "https://a.test/";
        for at in [NOW - DAY_MS, NOW, NOW + 60_000] {
            history.visited(url, false, at);
        }
        // The one a minute later is the same visit still, and counts for how often it is gone to.
        assert_eq!(times(&history, url), [NOW - DAY_MS, NOW + 60_000]);
        let answer = history.answer(None, NOW);
        assert_eq!(
            (answer.entries[0].visits, answer.entries[0].last),
            (3, NOW + 60_000)
        );
        for nth in 1..=100 {
            history.visited(url, false, NOW + nth * DAY_MS);
        }
        let kept = times(&history, url);
        assert_eq!(
            (kept.len(), kept.last()),
            (TIMES, Some(&(NOW + 100 * DAY_MS)))
        );
    }

    #[test]
    fn a_reader_is_told_only_what_changed_since() {
        let mut history = History::default();
        history.visited("https://a.test/", false, NOW);
        history.visited("https://b.test/", false, NOW);
        let cursor = history.answer(None, NOW).cursor;
        let nothing = history.answer(Some(&cursor), NOW);
        assert!(!nothing.full && nothing.entries.is_empty() && nothing.removed.is_empty());

        history.visited("https://a.test/", false, NOW);
        history.titled("https://a.test/", "A");
        history.forget(&Forget::Urls {
            urls: vec!["https://b.test/".into()],
        });
        let next = history.answer(Some(&cursor), NOW);
        assert!(!next.full);
        assert_eq!(urls(&next), ["https://a.test/"]);
        assert_eq!(
            (next.entries[0].visits, next.entries[0].title),
            (2, Some("A"))
        );
        assert_eq!(next.removed, ["https://b.test/"]);
    }

    #[test]
    fn a_reader_of_another_day_or_another_run_is_told_everything() {
        let file = std::env::temp_dir().join("intentic-no-such-history.json");
        let mut before = History::load(file.clone(), NOW);
        before.visited("https://a.test/", false, NOW);
        let cursor = before.answer(None, NOW).cursor;
        assert!(before.answer(Some(&cursor), NOW + DAY_MS).full);
        assert!(before.answer(Some("1"), NOW).full);
        assert!(
            History::load(file, NOW + 5000)
                .answer(Some(&cursor), NOW + 5000)
                .full
        );
    }

    #[test]
    fn the_pages_worth_least_go_together_and_a_reader_hears_of_each() {
        let mut history = History::default();
        for nth in 0..KEPT as u64 {
            history.visited(&format!("https://{nth}.test/"), false, NOW + nth);
        }
        let cursor = history.answer(None, NOW).cursor;
        history.visited("https://one-more.test/", false, NOW);
        assert_eq!(history.pages.len(), KEPT + 1 - LET_GO);
        assert!(history.pages.contains_key("https://one-more.test/"));
        assert!(!history.pages.contains_key("https://0.test/"));
        let next = history.answer(Some(&cursor), NOW);
        assert_eq!((next.full, next.removed.len()), (false, LET_GO));

        // More went than is remembered of: everything, rather than a page kept that is gone.
        let many = (LET_GO as u64..KEPT as u64).map(|nth| format!("https://{nth}.test/"));
        history.forget(&Forget::Urls {
            urls: many.collect(),
        });
        assert!(history.answer(Some(&cursor), NOW).full);
    }

    #[test]
    fn forgetting_takes_only_what_was_named() {
        let mut history = History::default();
        for (url, at) in [
            ("https://a.test/", NOW),
            ("https://b.test/", NOW + 20),
            ("https://c.test/", NOW + 30),
        ] {
            history.visited(url, false, at);
        }
        assert_eq!(
            history.forget(&Forget::Range {
                from: (NOW + 20) as f64,
                to: (NOW + 30) as f64
            }),
            HashSet::from(["https://b.test/".to_string()])
        );
        assert_eq!(
            history.forget(&Forget::Urls {
                urls: vec!["https://a.test/".into(), "https://none.test/".into()]
            }),
            HashSet::from(["https://a.test/".to_string()])
        );
        assert_eq!(history.pages.len(), 1);
        assert_eq!(history.forget(&Forget::All).len(), 1);
    }

    #[test]
    fn a_page_seen_before_the_hour_that_is_forgotten_stays_as_it_was_then() {
        let mut history = History::default();
        let url = "https://a.test/";
        history.visited(url, true, NOW - 7 * DAY_MS);
        history.visited(url, false, NOW);
        let hour = Forget::Range {
            from: (NOW - 3_600_000) as f64,
            to: (NOW + 1) as f64,
        };
        assert_eq!(history.forget(&hour), HashSet::new());
        assert_eq!(times(&history, url), [NOW - 7 * DAY_MS]);
        assert_eq!(history.answer(None, NOW).entries[0].visits, 1);
    }

    #[test]
    fn it_is_there_after_a_restart_and_a_file_from_before_the_times_is_read() {
        let dir = std::env::temp_dir().join(format!("intentic-history-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("history.json");
        let old = format!(r#"[{{"url":"https://old.test/","visits":3,"last":{NOW}}}]"#);
        std::fs::write(&file, old).unwrap();

        let mut history = History::load(file.clone(), NOW);
        assert_eq!(times(&history, "https://old.test/"), [NOW]);
        history.visited("https://old.test/", true, NOW + DAY_MS);
        let (at, bytes) = history.unsaved(NOW, false).unwrap();
        save(&at, &bytes).unwrap();
        assert_eq!(history.unsaved(NOW, true), None);
        let again = History::load(file, NOW + DAY_MS);
        assert_eq!(times(&again, "https://old.test/"), [NOW, NOW + DAY_MS]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn it_is_written_now_and_then_and_always_at_the_end() {
        let mut history = History::load("/nowhere/history.json".into(), NOW);
        history.visited("https://a.test/", false, NOW);
        assert!(history.unsaved(NOW, false).is_some());
        history.visited("https://b.test/", false, NOW + 1000);
        assert_eq!(history.unsaved(NOW + 1000, false), None);
        assert!(history.waits(NOW + 1000));
        assert!(history.unsaved(NOW + 2000, true).is_some());
        assert!(!history.waits(NOW + 2000));
    }
}
