//! The tabs of one place the browser is drawn in (a window's page), with no window behind them: what opens where, what is
//! in front once a tab goes, and what comes back. Pure, so the rules a person's hands know are tested by value.

use super::address;
use super::bar;
use super::reading::Reading;
use super::session::Kept;
use super::stands::Stands;
use crate::local::shown_name;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

/// How many closed tabs are kept to bring back.
const CLOSED_KEPT: usize = 25;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Going {
    pub url: String,
    /// In milliseconds since 1970, as the host's own clock counts.
    pub since: u64,
}

/// How many tabs stand side by side at most.
pub const SIDE_BY_SIDE: usize = 3;

/// The side of another tab.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Side {
    Left,
    Right,
}

/// What stands in a tab that has no page: a window of its own, which the screen of Intentic OS puts in the tab's place
/// (programs.rs).
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Program {
    /// Of an app that runs on this computer, in a sandbox.
    App,
    /// The app's main window, on a page of its own: Passwords, say, or Repair.
    Own,
    /// The app's, on a folder.
    Folder,
}

/// What the editor draws in a tab, where no site does (editor.rs): Intentic's own page, signed in as the workspace is, never
/// one of the web's and never an agent's to work on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Drawn {
    /// The editor itself: a sandbox, or a page of the person's own (the sign-in, the way to another sandbox).
    Editor,
    /// One thing of a sandbox's and nothing else: an app, or a panel.
    App,
}

#[derive(Debug, Clone, PartialEq, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Tab {
    /// Unique in the app's life, never reused: a late word about a closed tab finds nothing.
    pub id: u32,
    /// The id the strip has it by where it came in the place of another ([`Tabs::swap`]): the same tab with something else in
    /// it, which neither folds away nor grows in.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub key: Option<u32>,
    /// The page's address; empty for a new tab, which the app's own start page is drawn in.
    pub url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub favicon: Option<String>,
    pub loading: bool,
    /// Its site took a press for itself, and what that leads to is not there yet (page-looks' moves.ts). Nothing loads, so the
    /// engine says nothing of it.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub moving: bool,
    /// Where it set out for, until that address answers: what the address bar says it waits on, and since when.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub going: Option<Going>,
    pub back: bool,
    pub forward: bool,
    /// Dark by itself, made dark here, or as it was made (looks.rs); not said until its page has.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub look: Option<super::looks::Look>,
    /// Its page is one to read, an article say (looks.rs), and can be read as a document.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub readable: bool,
    /// It is read as one: what is drawn is the app's, and no page of the site's (reading.rs).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reading: Option<Reading>,
    /// The words looked for in it (find.rs).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub find: Option<super::find::Find>,
    /// How much its page asked for and was not let have (blocker.rs).
    #[serde(skip_serializing_if = "is_none")]
    pub blocked: u32,
    /// Its site asked about cookies and was told no (blocker/consent.rs).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub refused: bool,
    /// The Chrome Web Store's page has no button of its own that works in it (extensions/store.rs).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub bare_store: bool,
    /// Its page came over a connection that proves nothing, whatever its address says (engine/page.rs).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub unproven: bool,
    /// Its site is known to do harm, whether the person went on to it or stands before the warning (engine/dangers.rs).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub dangerous: bool,
    /// Its page's process died: nothing is drawn until it is reloaded.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub crashed: bool,
    /// Why the file or folder it is on is not shown (documents.rs): nothing is drawn until it is reloaded.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trouble: Option<super::documents::Trouble>,
    /// An agent opened it (agent_access.rs).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub agent: bool,
    /// Which other account of the person's its sites are signed in with (accounts.rs).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account: Option<u32>,
    /// Held at the strip's start, drawn as its icon alone, and spared by "Close other tabs".
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub pinned: bool,
    /// The address it was pinned at, which it comes back on (pinned_site.rs).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub home: Option<String>,
    /// Where one pinned before such an address was kept came back. It is not brought back there: only what is known of it.
    #[serde(skip)]
    pub stood: Option<String>,
    /// The tab whose page opened it.
    #[serde(skip)]
    pub opener: Option<u32>,
    /// Back leaves it for that one ([`Tabs::returns`]), as the strip's page is told.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub returns: bool,
    /// How large its page is, in hundredths of what it was made; not said where it is as it was made.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub zoom: Option<u32>,
    /// The editor draws it, and no site.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub drawn: Option<Drawn>,
    /// The sandbox such a page is of, where it is of one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sandbox: Option<String>,
    /// What such a page has on the bar (bar.rs).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub bar: Vec<bar::Item>,
    /// The tabs with the same number stand side by side, next to each other on the strip.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub split: Option<u32>,
    /// Its part of the width there, against the others'; all the same where none of them says.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub share: Option<f64>,
    /// It has no page: a window stands in it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub program: Option<Program>,
    /// That window, by the screen's number for it.
    #[serde(skip)]
    pub window: Option<i64>,
    /// The app that window is of: by the key its sandbox has for it where it was asked for by that, or as the program calls
    /// itself.
    #[serde(skip)]
    pub app: Option<String>,
    /// Which of the app's own pages that window is on, by the word of its route, where it is the main one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page: Option<String>,
    /// A window of its app is on its way, and stands in it once it is there (programs.rs).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub awaits: bool,
    /// The monitor of Intentic OS's screen it goes back to when that is there again (screen.rs).
    #[serde(skip)]
    pub monitor: Option<String>,
    /// It has no page now: brought back from before (session.rs), or not looked at for long (rest.rs). One is made when it is
    /// looked at.
    #[serde(skip)]
    pub asleep: bool,
}

#[allow(clippy::trivially_copy_pass_by_ref)]
fn is_none(count: &u32) -> bool {
    *count == 0
}

impl Tab {
    pub fn new(id: u32, url: &str) -> Self {
        Tab {
            id,
            url: url.to_string(),
            // A site's page says what it is called, and one on a file never does.
            title: address::file(url).map(|path| shown_name(&path)),
            loading: !url.is_empty(),
            ..Tab::default()
        }
    }

    /// The editor's page at `url`, of `sandbox` where it is of one. Not said to load: what its page has to say of itself
    /// comes with the first thing it draws.
    pub fn drawn(id: u32, url: &str, drawn: Drawn, sandbox: Option<String>) -> Self {
        Tab {
            drawn: Some(drawn),
            sandbox,
            loading: false,
            ..Tab::new(id, url)
        }
    }

    /// The window `window`, which is called `title`.
    pub fn standing(id: u32, program: Program, window: i64, title: &str) -> Self {
        Tab {
            title: Some(title.to_string()),
            program: Some(program),
            window: Some(window),
            loading: false,
            ..Tab::new(id, &format!("{}{window}", address::WINDOW))
        }
    }

    /// Whether a site's page is what it shows, or will be: none of the editor's, and no window.
    pub fn is_site(&self) -> bool {
        self.drawn.is_none() && self.program.is_none()
    }

    /// The address it is known to be pinned on, where it is pinned.
    pub fn pinned_on(&self) -> Option<&str> {
        let on = self.home.as_deref().or(self.stood.as_deref());
        on.filter(|_| self.pinned)
    }

    /// Whether it is a new tab: no page yet, and no window.
    pub fn is_new(&self) -> bool {
        self.url.is_empty() && self.program.is_none()
    }

    /// Whether it is where sandbox `id` itself is, and not something of it.
    pub fn is_sandbox(&self, id: &str) -> bool {
        self.drawn == Some(Drawn::Editor) && self.sandbox.as_deref() == Some(id)
    }
}

/// Whether a part of a split's width can be this one. Pure.
fn is_share(share: f64) -> bool {
    share.is_finite() && share > 0.0
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Tabs {
    list: Vec<Tab>,
    active: Option<u32>,
    /// The one that was before it.
    before: Option<u32>,
    /// It is the strip of a monitor of Intentic OS, on which a new tab by itself is the desktop: a place the strip has a mark
    /// of its own for, and no tab on it. So it is there while it is in front, and gone as it is left.
    has_desktop: bool,
    /// The one the desktop came over, which it goes back to.
    under: Option<u32>,
    /// Where a tab opened from the one in front goes: after the last one opened from it, as every browser stacks links.
    opened_after: Option<u32>,
    /// Closed last at the end, each with the place it had.
    closed: Vec<(usize, Tab)>,
}

impl Tabs {
    /// The tabs as they were kept, under ids of their own.
    pub fn restored(kept: Kept, mut id: impl FnMut() -> u32) -> Self {
        let mut splits = HashMap::new();
        let list: Vec<Tab> = kept
            .tabs
            .into_iter()
            .map(|tab| Tab {
                id: id(),
                stood: (tab.pinned && tab.home.is_none()).then(|| tab.url.clone()),
                url: tab.url,
                title: tab.title,
                favicon: tab.favicon,
                pinned: tab.pinned,
                home: tab.home,
                drawn: tab.drawn,
                sandbox: tab.sandbox,
                account: tab.account,
                readable: tab.reading.is_some(),
                reading: tab.reading.map(|at| Reading { at, here: false }),
                split: tab
                    .split
                    .map(|split| *splits.entry(split).or_insert_with(&mut id)),
                share: tab.share.filter(|share| is_share(*share)),
                monitor: tab.monitor,
                asleep: true,
                ..Tab::default()
            })
            .collect();
        let mut tabs = Tabs {
            list,
            ..Tabs::default()
        };
        tabs.settle();
        tabs.active = tabs.near(kept.active);
        tabs
    }

    /// What is kept of these tabs; of a place whose last one was just closed, that one.
    pub fn kept(&self, stands: &Stands) -> Option<Kept> {
        Kept::of(&self.list, self.active, stands).or_else(|| {
            let (_, last) = self.closed.last().filter(|_| self.list.is_empty())?;
            Kept::of(std::slice::from_ref(last), Some(last.id), stands)
        })
    }

    /// Every tab on the strip.
    pub fn list(&self) -> &[Tab] {
        &self.list
    }

    /// The tab at place `at` or nearest right of it, or else left.
    fn near(&self, at: usize) -> Option<u32> {
        let last = self.list.len().checked_sub(1)?;
        self.list.get(at.min(last)).map(|tab| tab.id)
    }

    /// Another in front, or none. A look at the desktop changes nothing about which two somebody goes between.
    fn turn(&mut self, id: Option<u32>) {
        if self.active == id {
            return;
        }
        let under = self.under.take();
        if self.on_desktop() {
            let desktop = self.active;
            self.list.retain(|tab| Some(tab.id) != desktop);
            self.active = under;
            if under.is_some() && under == id {
                return;
            }
        } else if under.is_some() {
            // A page was opened on it since.
            self.before = under;
        }
        if id.is_some_and(|id| self.is_desktop(id)) {
            self.under = self.active;
        } else {
            self.before = self.active.or(self.before);
        }
        self.active = id;
    }

    /// The one that was in front before this one, where it is still there.
    pub fn before(&self) -> Option<u32> {
        self.under
            .or(self.before)
            .filter(|id| Some(*id) != self.active && self.at(*id).is_some())
    }

    /// From now on a new tab by itself is the desktop here.
    pub fn with_desktop(&mut self) {
        self.has_desktop = true;
        self.settle();
    }

    fn is_desktop(&self, id: u32) -> bool {
        let is_its = |tab: &Tab| tab.is_new() && tab.split.is_none();
        self.has_desktop && self.get(id).is_some_and(is_its)
    }

    /// Whether the desktop is what is in front.
    pub fn on_desktop(&self) -> bool {
        self.active.is_some_and(|id| self.is_desktop(id))
    }

    pub fn active(&self) -> Option<u32> {
        self.active
    }

    pub fn get(&self, id: u32) -> Option<&Tab> {
        self.list.iter().find(|tab| tab.id == id)
    }

    pub fn get_mut(&mut self, id: u32) -> Option<&mut Tab> {
        self.list.iter_mut().find(|tab| tab.id == id)
    }

    pub fn each(&mut self, does: impl FnMut(&mut Tab)) {
        self.list.iter_mut().for_each(does);
    }

    /// Whether `tab` is among the first ones: pinned, or side by side with one that is.
    fn leads(&self, tab: &Tab) -> bool {
        let beside = self.list.iter().filter(|other| other.split == tab.split);
        tab.pinned || (tab.split.is_some() && beside.into_iter().any(|other| other.pinned))
    }

    /// How many those are.
    fn leading(&self) -> usize {
        self.list.iter().filter(|tab| self.leads(tab)).count()
    }

    /// The place after tab `id` and all that stands side by side with it.
    fn past(&self, id: u32) -> usize {
        let last = self.beside(id).last().and_then(|last| self.at(*last));
        last.map_or(self.list.len(), |last| last + 1)
    }

    /// The strip as it is to be whatever was done to it: the pinned ones first, a split of one tab is none, and nor is a desktop
    /// that is not in front, as what an empty half of a split leaves.
    fn settle(&mut self) {
        let mut many: HashMap<u32, usize> = HashMap::new();
        for split in self.list.iter().filter_map(|tab| tab.split) {
            *many.entry(split).or_default() += 1;
        }
        for tab in &mut self.list {
            if tab.split.is_none_or(|split| many[&split] < 2) {
                (tab.split, tab.share) = (None, None);
            }
        }
        let gone: HashSet<u32> = self
            .list
            .iter()
            .filter(|tab| self.active != Some(tab.id) && self.is_desktop(tab.id))
            .map(|tab| tab.id)
            .collect();
        self.list.retain(|tab| !gone.contains(&tab.id));
        let leads: HashSet<u32> = self
            .list
            .iter()
            .filter(|tab| self.leads(tab))
            .map(|tab| tab.id)
            .collect();
        self.list.sort_by_key(|tab| !leads.contains(&tab.id));
    }

    fn at(&self, id: u32) -> Option<usize> {
        self.list.iter().position(|tab| tab.id == id)
    }

    /// A tab opened by the person: at the strip's end, in front.
    pub fn open(&mut self, tab: Tab) {
        self.opened_after = None;
        let id = tab.id;
        self.list.push(tab);
        self.turn(Some(id));
    }

    /// The editor's page `tab` in front: in the place of the new tab it was asked for on, under that one's id, or at the
    /// strip's end.
    pub fn open_editor(&mut self, tab: Tab) -> u32 {
        let new = self.active.filter(|id| {
            let front = self.get(*id);
            front.is_some_and(|front| front.url.is_empty())
        });
        let Some(id) = new else {
            let id = tab.id;
            self.open(tab);
            return id;
        };
        self.swap(id, Tab { id, ..tab });
        self.opened_after = None;
        id
    }

    /// The tab sandbox `id` is in; for none, the one with a page of the person's own.
    pub fn editor_on(&self, sandbox: Option<&str>) -> Option<&Tab> {
        self.list.iter().find(|tab| match sandbox {
            Some(id) => tab.is_sandbox(id),
            None => tab.drawn == Some(Drawn::Editor) && tab.sandbox.is_none(),
        })
    }

    /// A tab an agent opened: at the strip's end, and in front only where nothing was.
    pub fn open_behind(&mut self, tab: Tab) {
        self.active = self.active.or(Some(tab.id));
        self.list.push(tab);
    }

    /// A tab a page opened: beside the page it came from, in front unless it was asked for in the background.
    pub fn open_from(&mut self, opener: u32, tab: Tab, front: bool) {
        let Some(home) = self.at(opener) else {
            return self.open(tab);
        };
        let after = self
            .opened_after
            .and_then(|last| self.at(last))
            .filter(|last| *last > home)
            .unwrap_or(home);
        let id = tab.id;
        // Never between two that stand side by side, and a pinned page's links after every pinned tab.
        let after = self.past(self.list[after].id);
        self.list.insert(after.max(self.leading()), tab);
        self.opened_after = Some(id);
        if front {
            self.select(id);
        }
    }

    /// The tab Back goes to from tab `id`, closing it: the one it was opened from, where its own page has nothing before it.
    /// A pinned tab is there to stay.
    pub fn returns(&self, id: u32) -> Option<u32> {
        let tab = self.get(id).filter(|tab| !tab.back && !tab.pinned)?;
        tab.opener.filter(|opener| self.at(*opener).is_some())
    }

    /// Puts `tab` in the place of tab `id`, which is gone and not to be brought back. On the strip it is that one still.
    pub fn swap(&mut self, id: u32, tab: Tab) -> bool {
        let Some(at) = self.at(id) else {
            return false;
        };
        for held in [
            &mut self.active,
            &mut self.before,
            &mut self.under,
            &mut self.opened_after,
        ] {
            if *held == Some(id) {
                *held = Some(tab.id);
            }
        }
        let was = &self.list[at];
        let key = was.key.unwrap_or(was.id);
        self.list[at] = Tab {
            key: (key != tab.id).then_some(key),
            pinned: was.pinned,
            home: was.home.clone(),
            stood: was.stood.clone(),
            split: was.split,
            share: was.share,
            // What the editor draws is signed in as nobody but the person.
            account: tab.account.or(was.account).filter(|_| tab.drawn.is_none()),
            ..tab
        };
        true
    }

    /// The files dropped on tab `on`, or with no tab in front, on the strip: one tab each, side by side, the first in front
    /// and the others not read until they are looked at. A new tab takes the first of them itself.
    pub fn dropped(&mut self, on: Option<u32>, tabs: Vec<Tab>) {
        let mut beside = on.filter(|id| self.at(*id).is_some());
        for (nth, tab) in tabs.into_iter().enumerate() {
            let id = tab.id;
            let is_new = |tab: &Tab| tab.url.is_empty();
            match beside {
                Some(new) if nth == 0 && self.get(new).is_some_and(is_new) => {
                    self.swap(new, tab);
                    self.select(id);
                }
                Some(opener) => self.open_from(opener, tab, nth == 0),
                None => self.open(tab),
            }
            beside = Some(id);
        }
    }

    pub fn select(&mut self, id: u32) -> bool {
        if self.at(id).is_none() {
            return false;
        }
        if self.active != Some(id) {
            self.turn(Some(id));
            self.opened_after = None;
        }
        true
    }

    /// Takes tab `id` off the strip. In front of it now, if it was: what stood beside it, or its right-hand neighbour, or the
    /// left one at the strip's end; and of the desktop what it came over.
    fn remove(&mut self, id: u32) -> Option<(usize, Tab)> {
        let at = self.at(id)?;
        let under = self.under.filter(|_| self.is_desktop(id));
        let next = self.next_beside(id).or(under);
        let tab = self.list.remove(at);
        if self.active == Some(id) {
            self.active = next.or_else(|| self.near(at));
        }
        for held in [&mut self.before, &mut self.under, &mut self.opened_after] {
            *held = held.filter(|held| *held != id);
        }
        self.under = self.under.filter(|under| Some(*under) != self.active);
        self.settle();
        Some((at, tab))
    }

    /// Takes the tab away, to be brought back where it had a page.
    pub fn close(&mut self, id: u32) -> Option<Tab> {
        let (at, tab) = self.remove(id)?;
        if !tab.url.is_empty() && tab.program.is_none() {
            self.closed.push((at, tab.clone()));
            if self.closed.len() > CLOSED_KEPT {
                self.closed.remove(0);
            }
        }
        Some(tab)
    }

    /* TO ANOTHER WINDOW'S STRIP: a tab is on one strip and no other. */

    /// Tab `id` for another strip.
    pub fn take(&mut self, id: u32) -> Option<Tab> {
        self.remove(id).map(|(_, tab)| tab)
    }

    /// `tab` from another strip, at place `to` or the end, and in front. A new tab that stands here alone goes: it was only
    /// there so that something was.
    pub fn arrive(&mut self, tab: Tab, to: Option<usize>) {
        let id = tab.id;
        if self.list.len() == 1 && self.list[0].url.is_empty() {
            self.list.clear();
            self.active = None;
        }
        let tab = Tab {
            split: None,
            share: None,
            ..tab
        };
        self.put(to.unwrap_or(self.list.len()), vec![tab]);
        self.select(id);
    }

    /// All of them, for the strip of another monitor while monitor `of` is gone: the pages, and none of the new tabs.
    pub fn leave(self, of: Option<String>) -> Vec<Tab> {
        let pages = self.list.into_iter().filter(|tab| !tab.url.is_empty());
        let of = |tab: Tab| Tab {
            monitor: tab.monitor.or_else(|| of.clone()),
            ..tab
        };
        pages.map(of).collect()
    }

    /// `tabs` at the strip's end, side by side as they were, behind what is in front.
    pub fn join_end(&mut self, tabs: Vec<Tab>) {
        self.active = self.active.or(tabs.first().map(|tab| tab.id));
        self.list.extend(tabs);
        self.settle();
    }

    /// Takes off the strip the tabs that are of `monitor`, which is there again.
    pub fn of_monitor(&mut self, monitor: &str) -> Vec<Tab> {
        let is_its = |tab: &&Tab| tab.monitor.as_deref() == Some(monitor);
        let ids: Vec<u32> = self.list.iter().filter(is_its).map(|tab| tab.id).collect();
        let its: Vec<Tab> = ids
            .iter()
            .filter_map(|id| self.get(*id).cloned())
            .map(|tab| Tab {
                monitor: None,
                ..tab
            })
            .collect();
        for id in ids {
            self.remove(id);
        }
        its
    }

    /// The new tabs go: they were only there so that something was.
    pub fn drop_new(&mut self) {
        self.list.retain(|tab| !tab.url.is_empty());
        self.active = self.active.filter(|id| self.at(*id).is_some());
    }

    /* SIDE BY SIDE. */

    /// The tabs that stand side by side with tab `id`, itself among them, left to right: itself alone in no split.
    pub fn beside(&self, id: u32) -> Vec<u32> {
        let split = self.get(id).and_then(|tab| tab.split);
        let is_its = |tab: &&Tab| tab.id == id || (split.is_some() && tab.split == split);
        self.list.iter().filter(is_its).map(|tab| tab.id).collect()
    }

    /// The one of those at its right, or else at its left; none in no split.
    fn next_beside(&self, id: u32) -> Option<u32> {
        let beside = self.beside(id);
        let own = beside.iter().position(|other| *other == id)?;
        let left = own.checked_sub(1).map(|left| &beside[left]);
        beside.get(own + 1).or(left).copied()
    }

    /// What is in front, left to right, each with its part of the width: one tab, or the split that one is in.
    pub fn panes(&self) -> Vec<(u32, f64)> {
        let front = self.active.map_or_else(Vec::new, |id| self.beside(id));
        let share = |id: u32| self.get(id).and_then(|tab| tab.share).unwrap_or(1.0);
        front.into_iter().map(|id| (id, share(id))).collect()
    }

    /// Puts tab `id` at the `side` of tab `by`, side by side with it from now on, as split `split` where that is in none. All
    /// of one width again, unless it only changes places there. Whether it is there: a split has only so much room.
    pub fn join(&mut self, id: u32, by: u32, side: Side, split: u32) -> bool {
        let (Some(at), Some(there)) = (self.at(id), self.get(by).map(|by| by.split)) else {
            return false;
        };
        let is_in = there.is_some() && self.list[at].split == there;
        if id == by || (!is_in && self.beside(by).len() >= SIDE_BY_SIDE) {
            return false;
        }
        let split = there.unwrap_or(split);
        let mut tab = self.list.remove(at);
        tab.split = Some(split);
        let Some(by) = self.at(by) else {
            return false;
        };
        self.list[by].split = Some(split);
        self.list.insert(by + usize::from(side == Side::Right), tab);
        if !is_in {
            self.even(split);
        }
        self.settle();
        self.select(id);
        true
    }

    /// Tab `id` out of its split: to place `to` of the strip without it, or right beside the others, on the side of them it
    /// was on. Whether it was in one.
    pub fn part(&mut self, id: u32, to: Option<usize>) -> bool {
        let Some((at, split)) = self.at(id).and_then(|at| Some((at, self.list[at].split?))) else {
            return false;
        };
        let is_first = self.beside(id).first() == Some(&id);
        let past = self.past(id) - 1;
        let tab = Tab {
            split: None,
            share: None,
            ..self.list.remove(at)
        };
        self.even(split);
        self.settle();
        self.put(to.unwrap_or(if is_first { at } else { past }), vec![tab]);
        true
    }

    /// The same of one that is not looked at any more: what stood beside it is in front.
    pub fn part_behind(&mut self, id: u32) -> bool {
        let next = self.next_beside(id);
        let was_front = self.active == Some(id);
        let is_out = self.part(id, None);
        if is_out && was_front {
            self.turn(next);
        }
        is_out
    }

    /// Every tab of the split tab `id` is in by itself again, each where it is, and the same one in front. Whether it was in
    /// one.
    pub fn separate(&mut self, id: u32) -> bool {
        let Some(split) = self.get(id).and_then(|tab| tab.split) else {
            return false;
        };
        let its = self.list.iter_mut().filter(|tab| tab.split == Some(split));
        its.for_each(|tab| (tab.split, tab.share) = (None, None));
        self.settle();
        true
    }

    /// The same of the seam alone between tab `id` and the one at its left: the ones on either side of it stay together, those
    /// from tab `id` on as split `split`. Whether there was one.
    pub fn cut(&mut self, id: u32, split: u32) -> bool {
        let its = self.beside(id);
        let Some(at) = its.iter().position(|one| *one == id).filter(|at| *at > 0) else {
            return false;
        };
        let was = self.get(id).and_then(|tab| tab.split);
        self.each(|tab| {
            if its[at..].contains(&tab.id) {
                tab.split = Some(split);
            }
        });
        [was, Some(split)]
            .into_iter()
            .flatten()
            .for_each(|split| self.even(split));
        self.settle();
        true
    }

    /// Every tab of `split` as wide as the others.
    fn even(&mut self, split: u32) {
        let its = self.list.iter_mut().filter(|tab| tab.split == Some(split));
        its.for_each(|tab| tab.share = None);
    }

    /// How the width of a split is shared out from now on.
    pub fn share(&mut self, shares: &[(u32, f64)]) {
        for (id, share) in shares.iter().filter(|(_, share)| is_share(*share)) {
            if let Some(tab) = self.get_mut(*id).filter(|tab| tab.split.is_some()) {
                tab.share = Some(*share);
            }
        }
    }

    /// The tabs signed in with `account`, closed ones as well.
    pub fn with(&self, account: Option<u32>) -> impl Iterator<Item = u32> + '_ {
        let closed = self.closed.iter().map(|(_, tab)| tab);
        let all = self.list.iter().chain(closed);
        all.filter(move |tab| tab.account == account)
            .map(|tab| tab.id)
    }

    /// Has the closed tabs of `account` never come back.
    pub fn without_closed(&mut self, account: u32) {
        self.closed.retain(|(_, tab)| tab.account != Some(account));
    }

    /// The closed tabs, newest first: what Reopen offers by name.
    pub fn closed(&self) -> Vec<Tab> {
        self.closed
            .iter()
            .rev()
            .map(|(_, tab)| tab.clone())
            .collect()
    }

    /// There is no way back to the closed tabs on what `is_gone`.
    pub fn forget_closed(&mut self, is_gone: impl Fn(&str) -> bool) {
        self.closed.retain(|(_, tab)| !is_gone(&tab.url));
    }

    /// Whether tab `id` is on the strip, or closed and to be brought back.
    pub fn has(&self, id: u32) -> bool {
        self.at(id).is_some() || self.closed.iter().any(|(_, tab)| tab.id == id)
    }

    /// A closed tab, by the id it had or else the last one, back where it was and in front, under the id the caller gives.
    /// The id it had.
    pub fn reopen(&mut self, which: Option<u32>, id: u32) -> Option<u32> {
        let kept = match which {
            Some(which) => self.closed.iter().position(|(_, tab)| tab.id == which),
            None => self.closed.len().checked_sub(1),
        };
        let (at, was) = self.closed.remove(kept?);
        let tab = Tab {
            title: was.title,
            favicon: was.favicon,
            pinned: was.pinned,
            home: was.home,
            stood: was.stood,
            drawn: was.drawn,
            sandbox: was.sandbox,
            account: was.account,
            loading: was.drawn.is_none(),
            ..Tab::new(id, &was.url)
        };
        self.put(at, vec![tab]);
        self.turn(Some(id));
        Some(was.id)
    }

    /// `tabs`, one or a whole split, at place `at` of the strip, or as near to it as they go: the pinned ones first, and
    /// nothing between two that stand side by side.
    fn put(&mut self, at: usize, tabs: Vec<Tab>) {
        let leading = self.leading();
        let at = if tabs.iter().any(|tab| tab.pinned) {
            at.min(leading)
        } else {
            at.clamp(leading, self.list.len())
        };
        let left = at.checked_sub(1).map(|left| &self.list[left]);
        let splits = |tab: &Tab| {
            let right = self.list.get(at);
            tab.split.is_some() && right.is_some_and(|right| right.split == tab.split)
        };
        let at = match left {
            Some(left) if splits(left) => self.past(left.id),
            _ => at,
        };
        self.list.splice(at..at, tabs);
    }

    /// Tab `id`, with all that stands side by side with it, to place `to` of the strip without them.
    pub fn move_to(&mut self, id: u32, to: usize) {
        let moved = self.beside(id);
        let (tabs, rest) = std::mem::take(&mut self.list)
            .into_iter()
            .partition(|tab| moved.contains(&tab.id));
        self.list = rest;
        self.put(to, tabs);
    }

    /// Pinned after the ones pinned before it; let go, it is the first of the rest. One in a split takes that along. A new
    /// tab has nothing to pin, nor has a window that is gone with the program it is of.
    pub fn pin(&mut self, id: u32, pinned: bool) {
        let may =
            |tab: &&mut Tab| tab.pinned != pinned && !tab.url.is_empty() && tab.program.is_none();
        let Some(tab) = self.get_mut(id).filter(may) else {
            return;
        };
        tab.pinned = pinned;
        tab.home = (pinned && tab.is_site()).then(|| tab.url.clone());
        let moved = self.beside(id);
        let (tabs, rest) = std::mem::take(&mut self.list)
            .into_iter()
            .partition(|tab| moved.contains(&tab.id));
        self.list = rest;
        self.put(self.leading(), tabs);
    }

    /// The tab `step` places along from the one in front, round the ends.
    pub fn along(&self, step: isize) -> Option<u32> {
        let at = self.at(self.active?)?;
        let count = isize::try_from(self.list.len()).ok()?;
        let next = (isize::try_from(at).ok()? + step).rem_euclid(count);
        let next = self.list.get(usize::try_from(next).ok()?);
        next.map(|tab| tab.id)
    }

    /// Ctrl+1…8 by place, and Ctrl+9 the last one, however many there are.
    pub fn nth(&self, digit: u8) -> Option<u32> {
        let tab = if digit == 9 {
            self.list.last()
        } else {
            self.list.get(usize::from(digit).checked_sub(1)?)
        };
        tab.map(|tab| tab.id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn three() -> Tabs {
        let mut tabs = Tabs::default();
        for id in 1..=3 {
            tabs.open(Tab::new(id, &format!("https://{id}.test/")));
        }
        tabs
    }
    fn ids_of(tabs: &[Tab]) -> Vec<u32> {
        tabs.iter().map(|tab| tab.id).collect()
    }

    fn ids(tabs: &Tabs) -> Vec<u32> {
        ids_of(tabs.list())
    }

    #[test]
    fn closing_the_tab_in_front_shows_its_right_neighbour_then_the_left_at_the_end() {
        let mut tabs = three();
        tabs.select(2);
        tabs.close(2);
        assert_eq!(tabs.active(), Some(3));
        tabs.close(3);
        assert_eq!(tabs.active(), Some(1));
        tabs.close(1);
        assert_eq!(tabs.active(), None);
    }

    #[test]
    fn back_goes_to_the_tab_it_was_opened_from_while_its_own_page_has_nothing_before_it() {
        let mut tabs = three();
        let mut from = Tab::new(4, "https://4.test/");
        from.opener = Some(2);
        tabs.open_from(2, from, true);
        assert_eq!((tabs.returns(4), tabs.returns(3)), (Some(2), None));
        tabs.get_mut(4).unwrap().back = true;
        assert_eq!(tabs.returns(4), None);
        tabs.get_mut(4).unwrap().back = false;
        tabs.pin(4, true);
        assert_eq!(tabs.returns(4), None);
        tabs.pin(4, false);
        tabs.close(2);
        assert_eq!(tabs.returns(4), None);
    }

    #[test]
    fn a_tab_is_held_to_the_address_it_was_pinned_at_until_it_is_let_go() {
        let mut tabs = three();
        tabs.pin(2, true);
        tabs.get_mut(2).unwrap().url = "https://2.test/far".to_string();
        let home = |tabs: &Tabs| tabs.get(2).unwrap().home.clone();
        assert_eq!(home(&tabs).as_deref(), Some("https://2.test/"));
        tabs.swap(2, Tab::new(4, "https://2.test/other"));
        assert_eq!(
            tabs.get(4).unwrap().home.as_deref(),
            Some("https://2.test/")
        );
        tabs.pin(4, false);
        assert_eq!(tabs.get(4).unwrap().home, None);
    }

    #[test]
    fn one_pinned_before_its_address_was_kept_is_known_by_where_it_came_back() {
        let mut tabs = three();
        tabs.pin(2, true);
        tabs.get_mut(2).unwrap().home = None;
        let kept = tabs.kept(&Stands::default()).unwrap();
        let mut next = 20;
        let mut back = Tabs::restored(kept, || {
            next += 1;
            next
        });
        let on = |tabs: &Tabs, id| tabs.get(id).unwrap().pinned_on().map(str::to_string);
        back.get_mut(21).unwrap().url = "https://far.test/".to_string();
        assert_eq!(on(&back, 21).as_deref(), Some("https://2.test/"));
        // It is not brought back there, and a tab that is not pinned is on nothing.
        assert_eq!((&back.get(21).unwrap().home, on(&back, 22)), (&None, None));
        back.pin(21, false);
        assert_eq!(on(&back, 21), None);
    }

    #[test]
    fn dropped_files_stand_side_by_side_beside_the_page_they_fell_on() {
        let files = |first: u32| -> Vec<Tab> {
            (first..first + 3)
                .map(|id| Tab::new(id, &format!("file:///{id}.pdf")))
                .collect()
        };
        let mut tabs = three();
        tabs.dropped(Some(1), files(4));
        assert_eq!(
            (ids(&tabs), tabs.active()),
            (vec![1, 4, 5, 6, 2, 3], Some(4))
        );
        // A new tab is one of them.
        tabs.open(Tab::new(7, ""));
        tabs.dropped(Some(7), files(8));
        assert_eq!(
            (ids(&tabs), tabs.active()),
            (vec![1, 4, 5, 6, 2, 3, 8, 9, 10], Some(8))
        );
        let mut none = Tabs::default();
        none.dropped(None, files(1));
        assert_eq!((ids(&none), none.active()), (vec![1, 2, 3], Some(1)));
    }

    #[cfg(unix)]
    #[test]
    fn a_tab_on_a_file_is_called_after_it_however_it_was_opened() {
        let title = |url: &str| Tab::new(1, url).title;
        assert_eq!(
            title("file:///home/me/A%20scan%231.pdf").as_deref(),
            Some("A scan#1.pdf")
        );
        assert_eq!(title("file:///home/me/trip/").as_deref(), Some("trip"));
        assert_eq!((title("https://a.test/x.pdf"), title("")), (None, None));
    }

    #[test]
    fn a_tab_in_anothers_place_stands_as_that_one_did() {
        let mut tabs = three();
        tabs.pin(2, true);
        tabs.select(2);
        assert!(tabs.swap(2, Tab::new(9, "file:///a.pdf")));
        assert_eq!((ids(&tabs), tabs.active()), (vec![9, 1, 3], Some(9)));
        assert!(tabs.get(9).is_some_and(|tab| tab.pinned));
        assert_eq!(
            (tabs.closed().len(), tabs.swap(2, Tab::new(10, ""))),
            (0, false)
        );
    }

    #[test]
    fn closing_a_tab_behind_leaves_the_one_in_front() {
        let mut tabs = three();
        tabs.close(1);
        assert_eq!((ids(&tabs), tabs.active()), (vec![2, 3], Some(3)));
    }

    #[test]
    fn pinned_tabs_lead_and_stay_together_wherever_a_tab_is_put() {
        let mut tabs = three();
        tabs.pin(3, true);
        tabs.pin(2, true);
        assert_eq!((ids(&tabs), tabs.active()), (vec![3, 2, 1], Some(3)));
        // A pinned one is dragged among the pinned, another among the rest.
        tabs.move_to(3, 2);
        tabs.move_to(1, 0);
        assert_eq!(ids(&tabs), vec![2, 3, 1]);
        // What a pinned page opens lands after them all.
        tabs.open_from(2, Tab::new(10, "https://a.test/"), false);
        assert_eq!(ids(&tabs), vec![2, 3, 10, 1]);
        tabs.pin(2, false);
        assert_eq!(ids(&tabs), vec![3, 2, 10, 1]);
        tabs.close(3);
        assert_eq!(tabs.reopen(None, 11), Some(3));
        assert_eq!(ids(&tabs), vec![11, 2, 10, 1]);
        assert!(tabs.get(11).is_some_and(|tab| tab.pinned));
        tabs.open(Tab::new(12, ""));
        tabs.pin(12, true);
        assert!(!tabs.get(12).is_some_and(|tab| tab.pinned));
    }

    #[test]
    fn links_opened_behind_stack_beside_their_page_in_the_order_they_were_opened() {
        let mut tabs = three();
        tabs.select(1);
        tabs.open_from(1, Tab::new(10, "https://a.test/"), false);
        tabs.open_from(1, Tab::new(11, "https://b.test/"), false);
        assert_eq!(
            (ids(&tabs), tabs.active()),
            (vec![1, 10, 11, 2, 3], Some(1))
        );
        // Looked elsewhere and came back: the next link starts beside its page again.
        tabs.select(3);
        tabs.select(1);
        tabs.open_from(1, Tab::new(12, "https://c.test/"), true);
        assert_eq!(
            (ids(&tabs), tabs.active()),
            (vec![1, 12, 10, 11, 2, 3], Some(12))
        );
    }

    #[test]
    fn closed_tabs_come_back_where_they_were_newest_first_and_a_blank_one_never() {
        let mut tabs = three();
        tabs.close(1);
        tabs.close(3);
        tabs.open(Tab::new(4, ""));
        tabs.close(4);
        assert_eq!(ids_of(&tabs.closed()), vec![3, 1]);
        assert!(tabs.has(3), "closed, and to be brought back");
        assert_eq!(tabs.reopen(None, 5), Some(3));
        assert!(!tabs.has(3) && tabs.has(5));
        assert_eq!(
            tabs.get(5).map(|tab| tab.url.as_str()),
            Some("https://3.test/")
        );
        assert_eq!(tabs.reopen(Some(1), 6), Some(1));
        assert_eq!((ids(&tabs), tabs.active()), (vec![6, 2, 5], Some(6)));
        assert_eq!(tabs.reopen(None, 7), None);
    }

    #[test]
    fn a_closed_tab_on_a_forgotten_page_does_not_come_back() {
        let mut tabs = three();
        tabs.close(1);
        tabs.close(3);
        tabs.forget_closed(|url| url == "https://3.test/");
        assert_eq!(ids_of(&tabs.closed()), vec![1]);
        assert_eq!(tabs.get(2).map(|tab| tab.id), Some(2), "an open one stays");
    }

    #[test]
    fn tabs_come_back_asleep_with_the_same_one_in_front() {
        let mut tabs = three();
        tabs.select(2);
        let stands = Stands::default();
        let kept = tabs.kept(&stands).unwrap();
        let mut next = 20;
        let back = Tabs::restored(kept.clone(), || {
            next += 1;
            next
        });
        assert_eq!((ids(&back), back.active()), (vec![21, 22, 23], Some(22)));
        assert!(back.list().iter().all(|tab| tab.asleep && !tab.loading));
        assert_eq!(back.kept(&stands), Some(kept));
        // The last tab closed takes the window with it, and is what bringing the window back brings.
        let mut one = Tabs::default();
        one.open(Tab::new(1, "https://1.test/"));
        one.close(1);
        assert_eq!(
            one.kept(&stands)
                .map(|kept| kept.tabs[0].url.clone())
                .as_deref(),
            Some("https://1.test/")
        );
        assert_eq!(Tabs::default().kept(&stands), None);
    }

    #[test]
    fn the_keyboard_goes_round_the_ends_and_nine_is_the_last() {
        let tabs = three();
        assert_eq!((tabs.along(1), tabs.along(-1)), (Some(1), Some(2)));
        assert_eq!(
            (tabs.nth(1), tabs.nth(9), tabs.nth(8), tabs.nth(0)),
            (Some(1), Some(3), None, None)
        );
        assert_eq!(Tabs::default().along(1), None);
    }

    /// Five tabs, 2 and 3 of them side by side, and 3 in front.
    fn split() -> Tabs {
        let mut tabs = three();
        tabs.open(Tab::new(4, "https://4.test/"));
        tabs.open(Tab::new(5, "https://5.test/"));
        assert!(tabs.join(3, 2, Side::Right, 90));
        tabs
    }

    fn front(tabs: &Tabs) -> Vec<u32> {
        tabs.panes().into_iter().map(|(id, _)| id).collect()
    }

    #[test]
    fn two_tabs_side_by_side_are_in_front_together_and_the_one_moved_there_has_the_bar() {
        let mut tabs = split();
        assert_eq!(
            (ids(&tabs), front(&tabs)),
            (vec![1, 2, 3, 4, 5], vec![2, 3])
        );
        assert_eq!(tabs.active(), Some(3));
        // Either of them brings both.
        tabs.select(5);
        assert_eq!(front(&tabs), vec![5]);
        tabs.select(2);
        assert_eq!((front(&tabs), tabs.active()), (vec![2, 3], Some(2)));
        // One from the far end, on the left of the first.
        assert!(tabs.join(5, 2, Side::Left, 91));
        assert_eq!(
            (ids(&tabs), front(&tabs)),
            (vec![1, 5, 2, 3, 4], vec![5, 2, 3])
        );
        // There is no room for a fourth, but to change places there is.
        assert!(!tabs.join(1, 5, Side::Left, 92));
        assert!(!tabs.join(5, 5, Side::Left, 92));
        assert!(tabs.join(5, 3, Side::Right, 92));
        assert_eq!(front(&tabs), vec![2, 3, 5]);
        assert!(!tabs.join(9, 1, Side::Left, 93), "gone meanwhile");
    }

    #[test]
    fn a_split_gives_up_a_tab_and_is_none_with_one_left() {
        let mut tabs = split();
        tabs.select(2);
        assert!(tabs.part(2, None));
        // On the side of the other it was on.
        assert_eq!((ids(&tabs), front(&tabs)), (vec![1, 2, 3, 4, 5], vec![2]));
        assert!(tabs.list().iter().all(|tab| tab.split.is_none()));
        assert!(!tabs.part(2, None), "in none");
        // The one beside it stays in front as one of them is closed.
        let mut tabs = split();
        tabs.close(3);
        assert_eq!((front(&tabs), tabs.active()), (vec![2], Some(2)));
        assert_eq!(tabs.reopen(None, 8), Some(3));
        assert_eq!((ids(&tabs), front(&tabs)), (vec![1, 2, 8, 4, 5], vec![8]));
    }

    #[test]
    fn a_tab_pulled_out_of_a_split_of_three_leaves_the_others_together_wherever_it_goes() {
        let three = || {
            let mut tabs = split();
            assert!(tabs.join(4, 3, Side::Right, 91));
            tabs.share(&[(2, 3.0)]);
            tabs
        };
        let out = |id: u32, to: Option<usize>| {
            let mut tabs = three();
            assert!(tabs.part(id, to));
            tabs.select(2);
            (ids(&tabs), tabs.panes())
        };
        let even = |a: u32, b: u32| vec![(a, 1.0), (b, 1.0)];
        // Out of the middle it stands after them.
        assert_eq!(out(3, None), (vec![1, 2, 4, 3, 5], even(2, 4)));
        assert_eq!(out(4, None), (vec![1, 2, 3, 4, 5], even(2, 3)));
        assert_eq!(out(3, Some(0)), (vec![3, 1, 2, 4, 5], even(2, 4)));
        assert_eq!(out(3, Some(9)), (vec![1, 2, 4, 5, 3], even(2, 4)));
        // Never between the two it left.
        assert_eq!(out(3, Some(2)), (vec![1, 2, 4, 3, 5], even(2, 4)));
    }

    #[test]
    fn a_tab_put_away_from_a_split_leaves_the_other_in_front() {
        let mut tabs = split();
        assert!(tabs.part_behind(3));
        assert_eq!((ids(&tabs), front(&tabs)), (vec![1, 2, 3, 4, 5], vec![2]));
        // One that was not the one with the bar goes as quietly.
        let mut tabs = split();
        assert!(tabs.part_behind(2));
        assert_eq!((ids(&tabs), front(&tabs)), (vec![1, 2, 3, 4, 5], vec![3]));
        assert!(!tabs.part_behind(2), "in none");
    }

    #[test]
    fn a_split_undone_leaves_every_tab_where_it_was_and_the_same_one_in_front() {
        let mut tabs = split();
        assert!(tabs.join(4, 3, Side::Right, 91));
        tabs.select(3);
        assert!(tabs.separate(2));
        assert_eq!((ids(&tabs), front(&tabs)), (vec![1, 2, 3, 4, 5], vec![3]));
        assert!(!tabs.separate(2), "in none");
        // Of three, one seam undone leaves the other two together, on whichever side of it they are.
        for (at, left, right) in [(3, vec![2], vec![3, 4]), (4, vec![2, 3], vec![4])] {
            let mut tabs = split();
            assert!(tabs.join(4, 3, Side::Right, 91));
            tabs.select(2);
            assert!(tabs.cut(at, 92));
            assert_eq!((ids(&tabs), front(&tabs)), (vec![1, 2, 3, 4, 5], left));
            tabs.select(4);
            assert_eq!(front(&tabs), right);
            assert!(!tabs.cut(2, 93), "nothing at its left");
        }
        // But for the pinned, which lead.
        let mut tabs = split();
        tabs.pin(3, true);
        assert_eq!(ids(&tabs), vec![2, 3, 1, 4, 5]);
        assert!(tabs.separate(3));
        assert_eq!(ids(&tabs), vec![3, 2, 1, 4, 5]);
    }

    #[test]
    fn a_split_is_moved_whole_and_nothing_comes_between_its_tabs() {
        let mut tabs = split();
        tabs.move_to(3, 0);
        assert_eq!(ids(&tabs), vec![2, 3, 1, 4, 5]);
        tabs.move_to(5, 1);
        assert_eq!(ids(&tabs), vec![2, 3, 5, 1, 4]);
        // Nor does what a page in it opens, or one that is brought from another strip.
        tabs.open_from(2, Tab::new(6, "https://6.test/"), false);
        assert_eq!(ids(&tabs), vec![2, 3, 6, 5, 1, 4]);
        tabs.arrive(Tab::new(7, "https://7.test/"), Some(1));
        assert_eq!(ids(&tabs), vec![2, 3, 7, 6, 5, 1, 4]);
        // The keyboard stops at each of them.
        tabs.select(2);
        assert_eq!(tabs.along(1), Some(3));
    }

    #[test]
    fn a_split_with_a_pinned_tab_stands_among_the_pinned_ones() {
        let mut tabs = split();
        tabs.pin(5, true);
        tabs.pin(3, true);
        assert_eq!(ids(&tabs), vec![5, 2, 3, 1, 4]);
        tabs.move_to(1, 0);
        assert_eq!(ids(&tabs), vec![5, 2, 3, 1, 4]);
        // Out of it, the other is one of the rest again; and a pinned one that joins an unpinned takes it along.
        tabs.part(2, None);
        assert_eq!(ids(&tabs), vec![5, 3, 2, 1, 4]);
        assert!(tabs.join(5, 4, Side::Right, 91));
        assert_eq!(ids(&tabs), vec![3, 4, 5, 2, 1]);
        tabs.pin(5, false);
        assert_eq!(ids(&tabs), vec![3, 4, 5, 2, 1]);
    }

    #[test]
    fn a_split_shares_its_width_as_it_is_told_until_another_joins() {
        let mut tabs = split();
        tabs.share(&[(2, 2.0), (3, 1.0), (1, 4.0), (3, f64::NAN), (2, -1.0)]);
        assert_eq!(tabs.panes(), vec![(2, 2.0), (3, 1.0)]);
        assert_eq!(tabs.get(1).and_then(|tab| tab.share), None, "in no split");
        tabs.join(3, 2, Side::Left, 90);
        assert_eq!(tabs.panes(), vec![(3, 1.0), (2, 2.0)]);
        // Kept with it, under a number of its own.
        let stands = Stands::default();
        let kept = tabs.kept(&stands).unwrap();
        let mut next = 100;
        let back = Tabs::restored(kept, || {
            next += 1;
            next
        });
        assert_eq!(front(&back).len(), 2);
        assert_eq!(back.panes()[1].1, 2.0);
        assert_ne!(back.list()[1].split, Some(90));
        tabs.join(1, 2, Side::Right, 90);
        assert_eq!(tabs.panes(), vec![(3, 1.0), (2, 1.0), (1, 1.0)]);
    }

    #[test]
    fn a_page_in_a_tabs_place_stands_beside_what_that_one_did() {
        let mut tabs = split();
        assert!(tabs.swap(3, Tab::new(9, "file:///a.pdf")));
        assert_eq!(front(&tabs), vec![2, 9]);
    }

    #[test]
    fn a_tab_goes_to_another_strip_and_is_on_that_one_alone() {
        let (mut from, mut to) = (split(), Tabs::default());
        to.open(Tab::new(20, ""));
        let moved = from.take(3).unwrap();
        to.arrive(moved, None);
        assert_eq!((ids(&from), front(&from)), (vec![1, 2, 4, 5], vec![2]));
        assert_eq!(
            (ids(&to), front(&to)),
            (vec![3], vec![3]),
            "in the new tab's place"
        );
        assert_eq!(from.reopen(None, 9), None, "it is not closed");
        assert!(from.take(3).is_none());
    }

    #[test]
    fn the_tab_that_was_in_front_before_is_known_while_it_is_there() {
        let mut tabs = three();
        tabs.select(1);
        assert_eq!(tabs.before(), Some(3));
        tabs.select(3);
        assert_eq!(tabs.before(), Some(1));
        tabs.close(1);
        assert_eq!(tabs.before(), None);
    }

    #[test]
    fn what_a_window_stands_in_is_neither_kept_nor_brought_back() {
        let mut tabs = three();
        tabs.open(Tab::standing(4, Program::App, 41, "Blender"));
        assert_eq!(
            tabs.get(4).and_then(|tab| tab.title.as_deref()),
            Some("Blender")
        );
        let kept = tabs.kept(&Stands::default()).unwrap();
        assert_eq!((kept.tabs.len(), kept.active), (3, 2));
        tabs.close(4);
        assert_eq!(tabs.closed(), Vec::new());
    }

    #[test]
    fn a_tab_in_the_place_of_another_is_that_one_still_on_the_strip() {
        let mut tabs = three();
        assert!(tabs.join(3, 2, Side::Right, 90));
        tabs.share(&[(2, 2.0), (3, 1.0)]);
        assert!(tabs.swap(3, Tab::standing(4, Program::App, 41, "GIMP")));
        assert_eq!((ids(&tabs), tabs.active()), (vec![1, 2, 4], Some(4)));
        assert_eq!(tabs.panes(), vec![(2, 2.0), (4, 1.0)], "as wide as it was");
        let key = |tabs: &Tabs, id: u32| tabs.get(id).and_then(|tab| tab.key);
        assert_eq!(key(&tabs, 4), Some(3));
        assert!(tabs.swap(4, Tab::new(5, "")));
        assert_eq!(key(&tabs, 5), Some(3), "as from the first of them on");
        assert!(tabs.swap(5, Tab::new(3, "")));
        assert_eq!(key(&tabs, 3), None, "it has that very id");
        assert!(!tabs.swap(9, Tab::new(6, "")), "gone meanwhile");
    }

    #[test]
    fn a_sandbox_takes_the_new_tab_it_was_chosen_on_and_has_one_tab() {
        let editor = |id: u32, sandbox: Option<&str>| {
            let url = "https://app.test/";
            Tab::drawn(id, url, Drawn::Editor, sandbox.map(str::to_string))
        };
        let mut tabs = three();
        assert_eq!(tabs.open_editor(editor(4, Some("a"))), 4);
        assert_eq!((ids(&tabs), tabs.active()), (vec![1, 2, 3, 4], Some(4)));
        tabs.open(Tab::new(5, ""));
        assert_eq!(tabs.open_editor(editor(6, Some("b"))), 5);
        assert_eq!((ids(&tabs), tabs.active()), (vec![1, 2, 3, 4, 5], Some(5)));
        let on = |tabs: &Tabs, id: Option<&str>| tabs.editor_on(id).map(|tab| tab.id);
        assert_eq!((on(&tabs, Some("a")), on(&tabs, None)), (Some(4), None));
        // An app of a sandbox's is not that sandbox.
        let app = Tab::drawn(7, "https://app.test/", Drawn::App, Some("c".into()));
        tabs.open_from(5, app, true);
        tabs.open(editor(8, None));
        assert_eq!((on(&tabs, Some("c")), on(&tabs, None)), (None, Some(8)));
        // Closed and brought back, it is one still.
        tabs.close(4);
        assert_eq!(tabs.reopen(None, 9), Some(4));
        assert_eq!(on(&tabs, Some("a")), Some(9));
        assert!(tabs.get(9).is_some_and(|tab| !tab.loading));
    }

    #[test]
    fn the_desktop_is_there_while_it_is_in_front_and_leaves_the_tabs_as_they_were() {
        let mut tabs = three();
        tabs.with_desktop();
        tabs.select(1);
        tabs.open(Tab::new(4, ""));
        assert_eq!((tabs.on_desktop(), tabs.before()), (true, Some(1)));
        // A look at it, and the one gone from last is still the one before that.
        tabs.select(1);
        assert_eq!((ids(&tabs), tabs.before()), (vec![1, 2, 3], Some(3)));
        // Gone on from there to another, that is what it came over.
        tabs.open(Tab::new(5, ""));
        tabs.select(2);
        assert_eq!((ids(&tabs), tabs.before()), (vec![1, 2, 3], Some(1)));
        // Closed, it gives way to what it came over too, and not to its neighbour.
        tabs.open(Tab::new(6, ""));
        tabs.close(6);
        assert_eq!((tabs.active(), tabs.before()), (Some(2), Some(1)));
    }

    #[test]
    fn a_page_opened_on_the_desktop_is_a_tab_and_half_of_a_split_is_no_desktop() {
        let mut tabs = three();
        tabs.with_desktop();
        tabs.open(Tab::new(4, ""));
        tabs.get_mut(4).unwrap().url = "https://4.test/".into();
        assert_eq!((tabs.on_desktop(), tabs.before()), (false, Some(3)));
        tabs.select(1);
        assert_eq!((ids(&tabs), tabs.before()), (vec![1, 2, 3, 4], Some(4)));

        tabs.open(Tab::new(5, ""));
        assert!(tabs.join(5, 1, Side::Right, 9));
        assert!(!tabs.on_desktop());
        tabs.select(2);
        assert_eq!(ids(&tabs), vec![1, 5, 2, 3, 4], "it waits beside the page");
        tabs.separate(1);
        assert_eq!(ids(&tabs), vec![1, 2, 3, 4]);
        // Anywhere else a new tab is one like any other.
        let mut plain = three();
        plain.open(Tab::new(4, ""));
        plain.select(1);
        assert_eq!((plain.on_desktop(), ids(&plain)), (false, vec![1, 2, 3, 4]));
    }

    #[test]
    fn a_dragged_tab_lands_where_it_was_let_go() {
        let mut tabs = three();
        tabs.move_to(1, 2);
        assert_eq!(ids(&tabs), vec![2, 3, 1]);
        tabs.move_to(1, 99);
        assert_eq!(ids(&tabs), vec![2, 3, 1]);
    }
}
