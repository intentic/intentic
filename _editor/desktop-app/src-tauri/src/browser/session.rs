//! THE TABS THAT COME BACK (2026-12-22), kept in one file as they change, so a quit, an update and a crash all leave them:
//! - A place of This computer's keeps its tabs with the folder it shows, its window closed or not, as its terminals are.
//! - A window of the browser's own that was open as the app ended comes back when the browser is next opened. One the
//!   person closed does not, but is what Ctrl+Shift+T brings back once a window has no closed tab left to, in this run or
//!   a later one.
//!
//!   After a restart the app asked for itself (an update) those windows come back at once.
//!
//! What comes back is asleep (tabs.rs `Tab::asleep`): it loads when it is looked at, not all at once.

use super::stands::{self, Stands};
use super::tabs::{Drawn, Tab};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

/// How many folders' tabs are kept, the ones used longest ago let go first.
const PLACES: usize = 60;
/// How many closed windows are kept to bring back.
const CLOSED: usize = 10;
/// A site's icon longer than this is fetched again rather than kept.
const ICON_MAX: usize = 8 * 1024;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct KeptTab {
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub favicon: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub pinned: bool,
    /// The address it was pinned at.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub home: Option<String>,
    /// The editor draws it (tabs.rs `Tab::drawn`), and the sandbox it is of. In a file from before 2026-12-25 a sandbox alone
    /// says so: until then only its apps were tabs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub drawn: Option<Drawn>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sandbox: Option<String>,
    /// The other account of the person's it is signed in with (accounts.rs).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account: Option<u32>,
    /// The ones with the same number stood side by side, each with its part of the width.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub split: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub share: Option<f64>,
    /// The monitor of Intentic OS's screen it goes back to when that is there again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub monitor: Option<String>,
    /// It is read as a document, from this block of it on (reading.rs).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reading: Option<f64>,
    /// Where it has been, and how its page stood (stands.rs).
    #[serde(default, skip_serializing_if = "stands::Kept::is_empty")]
    pub stands: stands::Kept,
}

impl KeptTab {
    /// The address of the document it reads, where it reads one.
    pub fn read(&self) -> Option<String> {
        self.reading.map(|_| self.url.clone())
    }

    /// A pinned tab as it comes back: on the address it was pinned at, as if it had been nowhere else since.
    fn at_home(self) -> Self {
        match &self.home {
            Some(home) if *home != self.url => KeptTab {
                url: home.clone(),
                title: None,
                reading: None,
                stands: stands::Kept::default(),
                ..self
            },
            _ => self,
        }
    }
}

/// The tabs of one place, left to right, and which was in front.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Kept {
    pub tabs: Vec<KeptTab>,
    #[serde(default)]
    pub active: usize,
    /// The monitor of Intentic OS's screen they were on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub monitor: Option<String>,
    /// There, a new tab was in front of them: the desktop, which the screen comes back on.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub on_new: bool,
    /// The sandbox in front of them, in a file from before a sandbox was a tab (2026-12-25): one of them now.
    #[serde(default, skip_serializing)]
    sandbox: Option<String>,
}

impl Kept {
    /// What is worth keeping of `tabs`: every page, none of the new tabs, nor what a window stands in. None when nothing is.
    pub fn of(tabs: &[Tab], active: Option<u32>, stands: &Stands) -> Option<Self> {
        let is_kept = |tab: &&Tab| !tab.url.is_empty() && tab.program.is_none();
        let pages: Vec<&Tab> = tabs.iter().filter(is_kept).collect();
        // A new tab in front leaves the page left of it there.
        let front = tabs.iter().position(|tab| Some(tab.id) == active);
        let before = front.map_or(0, |front| tabs[..=front].iter().filter(is_kept).count());
        (!pages.is_empty()).then(|| Kept {
            sandbox: None,
            monitor: None,
            on_new: false,
            active: before.saturating_sub(1),
            tabs: pages
                .into_iter()
                .map(|tab| KeptTab {
                    url: tab.url.clone(),
                    title: tab.title.clone(),
                    favicon: tab.favicon.clone().filter(|icon| icon.len() <= ICON_MAX),
                    pinned: tab.pinned,
                    home: tab.home.clone(),
                    drawn: tab.drawn,
                    sandbox: tab.sandbox.clone(),
                    account: tab.account,
                    split: tab.split,
                    share: tab.share,
                    monitor: tab.monitor.clone(),
                    reading: tab.reading.map(|reading| reading.at),
                    // The editor finds its own way back to where it was, by its address.
                    stands: match tab.drawn {
                        Some(_) => stands::Kept::default(),
                        None => stands.kept(tab.id, &tab.url),
                    },
                })
                .collect(),
        })
    }
}

impl Kept {
    /// The same as it comes back.
    pub fn at_home(mut self) -> Self {
        let tabs = self.tabs.into_iter();
        self.tabs = tabs.map(KeptTab::at_home).collect();
        self
    }

    /// The same, on `monitor` of Intentic OS's screen, with a new tab in front or not.
    pub fn on(self, monitor: Option<String>, on_new: bool) -> Self {
        Kept {
            monitor,
            on_new,
            ..self
        }
    }

    /// The same without the tabs that are `gone`, and the one in front, or the one before it, in front still. None when
    /// nothing is left.
    pub fn without(mut self, gone: impl Fn(&KeptTab) -> bool) -> Option<Self> {
        let front = self.tabs.iter().take(self.active + 1);
        self.active = front.filter(|tab| !gone(tab)).count().saturating_sub(1);
        self.tabs.retain(|tab| !gone(tab));
        (!self.tabs.is_empty()).then_some(self)
    }

    /// As a file from before a sandbox was a tab has it, with the one in front of its tabs among them, `at` its address.
    fn brought_up(mut self, at: &impl Fn(&str) -> String) -> Self {
        for tab in &mut self.tabs {
            if tab.sandbox.is_some() && tab.drawn.is_none() {
                tab.drawn = Some(Drawn::App);
            }
        }
        if let Some(sandbox) = self.sandbox.take() {
            self.tabs.insert(
                0,
                KeptTab {
                    url: at(&sandbox),
                    title: None,
                    favicon: None,
                    pinned: false,
                    home: None,
                    drawn: Some(Drawn::Editor),
                    sandbox: Some(sandbox),
                    account: None,
                    split: None,
                    share: None,
                    monitor: None,
                    reading: None,
                    stands: stands::Kept::default(),
                },
            );
            self.active = 0;
        }
        self
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Folder {
    /// Empty for This computer itself.
    key: String,
    #[serde(flatten)]
    kept: Kept,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Written {
    /// Used last at the end.
    places: Vec<Folder>,
    windows: Vec<Kept>,
    /// The windows the person closed, last at the end.
    closed: Vec<Kept>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    restarting: bool,
}

#[derive(Default)]
pub struct Session {
    file: PathBuf,
    places: Vec<Folder>,
    /// The windows open as the app last ended, until the browser is next opened.
    left: Vec<Kept>,
    /// The app is restarting, or did just now, by itself: whoever had the browser open goes on with it.
    pub restarting: bool,
    closed: Vec<Kept>,
    saved: Vec<u8>,
}

impl Session {
    /// `at` is the address a sandbox is at.
    pub fn load(file: PathBuf, at: impl Fn(&str) -> String) -> Self {
        let Written {
            places,
            windows,
            closed,
            restarting,
        } = super::history::read_or(&file, |ending| {
            // The documents of its tabs would be those of none, and deleted.
            let documents = file.with_file_name("reading");
            let _ = std::fs::rename(&documents, documents.with_extension(ending));
        })
        .unwrap_or_default();
        let brought_up = |kept: Vec<Kept>| -> Vec<Kept> {
            let kept = kept.into_iter();
            kept.map(|kept| kept.brought_up(&at)).collect()
        };
        Session {
            file,
            places,
            left: brought_up(windows),
            closed: brought_up(closed),
            restarting,
            ..Session::default()
        }
    }

    /// The tabs `key`'s place had when it was last drawn.
    pub fn place(&self, key: &str) -> Option<&Kept> {
        self.places
            .iter()
            .find(|place| place.key == key)
            .map(|place| &place.kept)
    }

    /// `key`'s place as it stands now, used last; none leaves it with no tabs.
    pub fn keep(&mut self, key: &str, kept: Option<Kept>) {
        let at = self.places.iter().position(|place| place.key == key);
        // Kept where it is while it stays the same, so telling an open place again rewrites nothing.
        if at.is_some_and(|at| Some(&self.places[at].kept) == kept.as_ref()) {
            return;
        }
        if let Some(at) = at {
            self.places.remove(at);
        }
        if let Some(kept) = kept {
            self.places.push(Folder {
                key: key.to_string(),
                kept,
            });
        }
        let over = self.places.len().saturating_sub(PLACES);
        self.places.drain(..over);
    }

    /// The windows the last run left, handed over once.
    pub fn take_left(&mut self) -> Vec<Kept> {
        std::mem::take(&mut self.left)
    }

    pub fn closed_window(&mut self, kept: Kept) {
        self.closed.push(kept);
        let over = self.closed.len().saturating_sub(CLOSED);
        self.closed.drain(..over);
    }

    pub fn forget_closed(&mut self) {
        self.closed.clear();
    }

    pub fn reopen_window(&mut self) -> Option<Kept> {
        self.closed.pop()
    }

    /// Every tab kept of a window that is not open now.
    pub fn each_tab(&mut self, mut does: impl FnMut(&mut KeptTab)) {
        let places = self.places.iter_mut().map(|place| &mut place.kept);
        let windows = self.left.iter_mut().chain(&mut self.closed);
        for tab in places.chain(windows).flat_map(|kept| &mut kept.tabs) {
            does(tab);
        }
    }

    /// Lets go of those that are `gone`, and of every window that had no other.
    pub fn without(&mut self, gone: impl Fn(&KeptTab) -> bool) {
        for windows in [&mut self.left, &mut self.closed] {
            let kept = std::mem::take(windows).into_iter();
            *windows = kept.filter_map(|kept| kept.without(&gone)).collect();
        }
        let places = std::mem::take(&mut self.places).into_iter();
        let places = places.filter_map(|Folder { key, kept }| {
            Some(Folder {
                key,
                kept: kept.without(&gone)?,
            })
        });
        self.places = places.collect();
    }

    /// The file and its next bytes with `open` the browser's own windows now, when they differ from what is on disk.
    pub fn unsaved(&mut self, open: Vec<Kept>) -> Option<(PathBuf, Vec<u8>)> {
        let written = Written {
            places: self.places.clone(),
            windows: self.left.iter().cloned().chain(open).collect(),
            closed: self.closed.clone(),
            restarting: self.restarting,
        };
        let bytes = serde_json::to_vec(&written).ok()?;
        if bytes == self.saved {
            return None;
        }
        self.saved.clone_from(&bytes);
        Some((self.file.clone(), bytes))
    }

    /// The last of them did not reach the disk: they are written again with the next, changed since or not.
    pub fn not_saved(&mut self) {
        self.saved.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kept(urls: &[&str], active: usize) -> Kept {
        Kept {
            tabs: urls
                .iter()
                .map(|url| KeptTab {
                    url: (*url).to_string(),
                    title: None,
                    favicon: None,
                    pinned: false,
                    home: None,
                    drawn: None,
                    sandbox: None,
                    account: None,
                    split: None,
                    share: None,
                    monitor: None,
                    reading: None,
                    stands: stands::Kept::default(),
                })
                .collect(),
            active,
            monitor: None,
            on_new: false,
            sandbox: None,
        }
    }

    fn at(sandbox: &str) -> String {
        format!("https://app.test/?sandbox={sandbox}")
    }

    fn of(tabs: &[Tab], active: Option<u32>) -> Option<Kept> {
        Kept::of(tabs, active, &Stands::default())
    }

    fn tabs(urls: &[&str]) -> Vec<Tab> {
        (1..).zip(urls).map(|(id, url)| Tab::new(id, url)).collect()
    }

    #[test]
    fn an_accounts_tabs_come_back_as_that_accounts_and_not_at_all_once_it_is_gone() {
        let mut open = tabs(&["https://a.test/", "https://b.test/", "https://c.test/"]);
        (open[0].account, open[2].account) = (Some(7), Some(7));
        let mixed = of(&open, Some(3)).unwrap();
        let written = serde_json::to_string(&mixed).unwrap();
        assert_eq!(serde_json::from_str::<Kept>(&written).unwrap(), mixed);
        let mut next = 10..;
        let back = crate::browser::tabs::Tabs::restored(mixed.clone(), || next.next().unwrap());
        let accounts: Vec<_> = back.list().iter().map(|tab| tab.account).collect();
        assert_eq!(accounts, [Some(7), None, Some(7)]);

        let alone = of(&open[2..], None).unwrap();
        let mut session = Session {
            closed: vec![alone.clone(), mixed.clone()],
            ..Session::default()
        };
        session.keep("/home/me", Some(alone));
        session.without(|tab| tab.account == Some(7));
        let left = session.reopen_window().unwrap();
        assert_eq!(
            (left.tabs[0].url.as_str(), left.active),
            ("https://b.test/", 0)
        );
        assert_eq!(left.tabs.len(), 1);
        assert!(session.reopen_window().is_none() && session.place("/home/me").is_none());
    }

    #[test]
    fn a_pinned_tab_comes_back_on_the_address_it_was_pinned_at() {
        let mut open = tabs(&["https://mail.test/", "https://news.test/today"]);
        open[0].pinned = true;
        open[0].home = Some("https://mail.test/".to_string());
        open[0].title = Some("Inbox".to_string());
        let there = of(&open, Some(1)).unwrap();
        assert_eq!(there.clone().at_home(), there);
        open[0].url = "https://mail.test/thread/7".to_string();
        let back = of(&open, Some(1)).unwrap().at_home();
        assert_eq!(
            (back.tabs[0].url.as_str(), back.tabs[0].title.as_deref()),
            ("https://mail.test/", None)
        );
        assert!(back.tabs[0].pinned);
        assert_eq!(back.tabs[1], there.tabs[1]);
    }

    #[test]
    fn pages_are_kept_with_the_one_in_front_and_new_tabs_are_not() {
        let open = tabs(&["https://a.test/", "", "https://b.test/", ""]);
        assert_eq!(
            of(&open, Some(3)),
            Some(kept(&["https://a.test/", "https://b.test/"], 1))
        );
        assert_eq!(
            of(&open, Some(2)),
            Some(kept(&["https://a.test/", "https://b.test/"], 0)),
            "a new tab in front leaves the page left of it there"
        );
        assert_eq!(of(&tabs(&["", ""]), Some(1)), None);
    }

    #[test]
    fn a_file_from_before_tabs_stood_side_by_side_is_read_as_it_was() {
        // One of its tabs was in a window of its own, which is on the strip now.
        let old: Kept = serde_json::from_str(
            r#"{"tabs":[{"url":"https://a.test/","out":{"x":1,"y":2,"width":900,"height":700}}],"active":0}"#,
        )
        .unwrap();
        assert_eq!(old, self::kept(&["https://a.test/"], 0));
    }

    #[test]
    fn a_window_kept_before_a_sandbox_was_a_tab_has_it_as_one() {
        let old = r#"{"tabs":[{"url":"https://a.test/"},{"url":"https://app.test/s/b/x","sandbox":"b"}],"active":1,"sandbox":"a","out":{"x":1,"y":2,"width":3,"height":4}}"#;
        let old: Kept = serde_json::from_str(old).unwrap();
        let now = old.brought_up(&at);
        let tabs: Vec<_> = now
            .tabs
            .iter()
            .map(|tab| (tab.url.as_str(), tab.drawn, tab.sandbox.as_deref()))
            .collect();
        assert_eq!(
            tabs,
            [
                (
                    "https://app.test/?sandbox=a",
                    Some(Drawn::Editor),
                    Some("a")
                ),
                ("https://a.test/", None, None),
                ("https://app.test/s/b/x", Some(Drawn::App), Some("b")),
            ]
        );
        assert_eq!(now.active, 0, "it was in front of them");
        assert_eq!(now.clone().brought_up(&at), now);
    }

    #[test]
    fn a_screen_left_on_a_new_tab_says_so_to_the_next_run() {
        let left = kept(&["https://a.test/"], 0).on(None, true);
        let saved = serde_json::to_string(&left).unwrap();
        assert!(serde_json::from_str::<Kept>(&saved).unwrap().on_new);
        let before = serde_json::to_string(&left.on(None, false)).unwrap();
        assert!(!before.contains("on_new"));
        assert!(!serde_json::from_str::<Kept>(&before).unwrap().on_new);
    }

    #[test]
    fn an_icon_too_long_to_keep_is_left_out() {
        let mut open = tabs(&["https://a.test/"]);
        open[0].favicon = Some("x".repeat(ICON_MAX + 1));
        let kept = of(&open, Some(1)).unwrap();
        assert_eq!(kept.tabs[0].favicon, None);
    }

    #[test]
    fn a_run_leaves_its_places_and_open_windows_to_the_next() {
        let file =
            std::env::temp_dir().join(format!("intentic-session-{}.json", std::process::id()));
        let mut run = Session::load(file.clone(), at);
        run.keep("", Some(kept(&["https://home.test/"], 0)));
        run.keep("/code/shop", Some(kept(&["http://localhost:5173/"], 0)));
        run.closed_window(kept(&["https://closed.test/"], 0));
        let open = || vec![kept(&["https://a.test/", "https://b.test/"], 1)];
        let (to, bytes) = run.unsaved(open()).unwrap();
        assert_eq!(run.unsaved(open()), None, "nothing changed since");
        run.not_saved();
        assert_eq!(run.unsaved(open()), Some((to.clone(), bytes.clone())));
        std::fs::write(to, bytes).unwrap();

        let mut next = Session::load(file.clone(), at);
        std::fs::remove_file(file).unwrap();
        assert_eq!(
            next.place("/code/shop"),
            Some(&kept(&["http://localhost:5173/"], 0))
        );
        assert_eq!(next.place("/code/other"), None);
        // Left until the browser is opened, over any number of runs that never do.
        let (_, bytes) = next.unsaved(Vec::new()).unwrap();
        assert!(String::from_utf8(bytes)
            .unwrap()
            .contains("https://b.test/"));
        assert_eq!(next.take_left(), open());
        assert_eq!(next.take_left(), Vec::new());
        assert_eq!(
            next.reopen_window(),
            Some(kept(&["https://closed.test/"], 0))
        );
        assert_eq!(next.reopen_window(), None);
    }

    #[test]
    fn the_folders_used_longest_ago_are_let_go() {
        let mut run = Session::default();
        for at in 0..=PLACES {
            run.keep(&at.to_string(), Some(kept(&["https://a.test/"], 0)));
        }
        assert_eq!(run.place("0"), None);
        assert!(run.place("1").is_some());
        run.keep("1", None);
        assert_eq!(run.place("1"), None);
    }

    #[test]
    fn the_documents_of_tabs_that_were_lost_are_kept_with_them() {
        let folder = std::env::temp_dir().join(format!("intentic-tabs-{}", std::process::id()));
        std::fs::create_dir_all(folder.join("reading")).unwrap();
        std::fs::write(folder.join("reading/a.json"), "a").unwrap();
        let load = || Session::load(folder.join("session.json"), str::to_string);
        load();
        assert!(folder.join("reading/a.json").exists());
        std::fs::write(folder.join("session.json"), "{").unwrap();
        load();
        let names = std::fs::read_dir(&folder).unwrap().flatten();
        let mut names: Vec<String> = names
            .map(|entry| entry.file_name().into_string().unwrap())
            .collect();
        names.sort();
        assert!(names.len() == 2, "{names:?}");
        assert!(names[0].starts_with("reading.unreadable-"), "{names:?}");
        assert!(names[1].starts_with("session.json.unreadable-"));
        std::fs::remove_dir_all(folder).unwrap();
    }
}
