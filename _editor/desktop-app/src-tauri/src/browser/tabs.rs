//! The tabs of one place the browser is drawn in (a window's page), with no window behind them: what opens where, what is
//! in front once a tab goes, and what comes back. Pure, so the rules a person's hands know are tested by value.

use super::address;
use super::bar;
use super::reading::Reading;
use super::session::{Frame, Kept};
use super::stands::Stands;
use crate::local::shown_name;
use serde::{Deserialize, Serialize};

/// How many closed tabs are kept to bring back.
const CLOSED_KEPT: usize = 25;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Going {
    pub url: String,
    /// In milliseconds since 1970, as the host's own clock counts.
    pub since: u64,
}

/// The window of its own a tab was taken out to (own_window.rs).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Default)]
pub struct Own {
    /// It has the keyboard.
    pub front: bool,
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
    /// The page's address; empty for a new tab, which the app's own start page is drawn in.
    pub url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub favicon: Option<String>,
    pub loading: bool,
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
    /// How much its page asked for and was not let have (blocker.rs).
    #[serde(skip_serializing_if = "is_none")]
    pub blocked: u32,
    /// The Chrome Web Store's page has no button of its own that works in it (extensions/store.rs).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub bare_store: bool,
    /// Its page's process died: nothing is drawn until it is reloaded.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub crashed: bool,
    /// Why the file or folder it is on is not shown (documents.rs): nothing is drawn until it is reloaded.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trouble: Option<super::documents::Trouble>,
    /// An agent opened it (agent_access.rs).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub agent: bool,
    /// Held at the strip's start, drawn as its icon alone, and spared by "Close other tabs".
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub pinned: bool,
    /// The editor draws it, and no site.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub drawn: Option<Drawn>,
    /// The sandbox such a page is of, where it is of one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sandbox: Option<String>,
    /// What such a page has on the bar (bar.rs).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub bar: Vec<bar::Item>,
    /// Its page is in a window of its own, and this is where it stands on the strip meanwhile.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub window: Option<Own>,
    /// Where that window is, or was when it was last in one.
    #[serde(skip)]
    pub frame: Option<Frame>,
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

    /// Whether it is where sandbox `id` itself is, and not something of it.
    pub fn is_sandbox(&self, id: &str) -> bool {
        self.drawn == Some(Drawn::Editor) && self.sandbox.as_deref() == Some(id)
    }
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Tabs {
    list: Vec<Tab>,
    active: Option<u32>,
    /// Where a tab opened from the one in front goes: after the last one opened from it, as every browser stacks links.
    opened_after: Option<u32>,
    /// Closed last at the end, each with the place it had.
    closed: Vec<(usize, Tab)>,
}

impl Tabs {
    /// The tabs as they were kept, under ids of their own; the ones in windows of their own `out` again, or on the strip
    /// where nobody asked for windows.
    pub fn restored(kept: Kept, out: bool, mut id: impl FnMut() -> u32) -> Self {
        let list: Vec<Tab> = kept
            .tabs
            .into_iter()
            .map(|tab| Tab {
                id: id(),
                url: tab.url,
                title: tab.title,
                favicon: tab.favicon,
                pinned: tab.pinned,
                drawn: tab.drawn,
                sandbox: tab.sandbox,
                readable: tab.reading.is_some(),
                reading: tab.reading.map(|at| Reading { at, here: false }),
                window: tab.out.filter(|_| out).map(|_| Own::default()),
                frame: tab.out,
                asleep: true,
                ..Tab::default()
            })
            .collect();
        let mut tabs = Tabs {
            list,
            ..Tabs::default()
        };
        tabs.active = tabs.beside(kept.active);
        tabs
    }

    /// What is kept of these tabs; of a place whose last one was just closed, that one.
    pub fn kept(&self, stands: &Stands) -> Option<Kept> {
        Kept::of(&self.list, self.active, stands).or_else(|| {
            let (_, last) = self.closed.last().filter(|_| self.list.is_empty())?;
            Kept::of(std::slice::from_ref(last), Some(last.id), stands)
        })
    }

    /// Every tab on the strip, the ones in windows of their own among them.
    pub fn list(&self) -> &[Tab] {
        &self.list
    }

    /// The tabs whose pages are this strip's window's own.
    pub fn here(&self) -> impl DoubleEndedIterator<Item = &Tab> {
        self.list.iter().filter(|tab| tab.window.is_none())
    }

    fn is_here(&self, id: u32) -> bool {
        self.here().any(|tab| tab.id == id)
    }

    /// The tab of this window's own at place `at` or nearest right of it, or else left.
    fn beside(&self, at: usize) -> Option<u32> {
        let (left, right) = self.list.split_at(at.min(self.list.len()));
        let mut near = right.iter().chain(left.iter().rev());
        near.find(|tab| tab.window.is_none()).map(|tab| tab.id)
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

    /// How many are pinned, which are the first ones.
    fn pinned(&self) -> usize {
        self.list.iter().take_while(|tab| tab.pinned).count()
    }

    fn at(&self, id: u32) -> Option<usize> {
        self.list.iter().position(|tab| tab.id == id)
    }

    /// A tab opened by the person: at the strip's end, in front.
    pub fn open(&mut self, tab: Tab) {
        self.opened_after = None;
        self.active = Some(tab.id);
        self.list.push(tab);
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

    /// The tab sandbox `id` is in, in a window of its own or not; for none, the one with a page of the person's own.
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
        // A pinned page's links open after every pinned tab, never among them.
        self.list.insert((after + 1).max(self.pinned()), tab);
        self.opened_after = Some(id);
        if front {
            self.select(id);
        }
    }

    /// Puts `tab` in the place of tab `id`, which is gone and not to be brought back.
    pub fn swap(&mut self, id: u32, tab: Tab) -> bool {
        let Some(at) = self.at(id) else {
            return false;
        };
        for held in [&mut self.active, &mut self.opened_after] {
            if *held == Some(id) {
                *held = Some(tab.id);
            }
        }
        self.list[at] = Tab {
            pinned: self.list[at].pinned,
            ..tab
        };
        true
    }

    /// The files dropped on tab `on`, or with no tab in front, on the strip: one tab each, side by side, the first in front
    /// and the others not read until they are looked at. A new tab takes the first of them itself, unless it is in a window
    /// of its own.
    pub fn dropped(&mut self, on: Option<u32>, tabs: Vec<Tab>) {
        let mut beside = on.filter(|id| self.at(*id).is_some());
        for (nth, tab) in tabs.into_iter().enumerate() {
            let id = tab.id;
            let is_new = |tab: &Tab| tab.url.is_empty() && tab.window.is_none();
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

    /// Not one in a window of its own, which is that window's to bring to the front.
    pub fn select(&mut self, id: u32) -> bool {
        if !self.is_here(id) {
            return false;
        }
        if self.active != Some(id) {
            self.active = Some(id);
            self.opened_after = None;
        }
        true
    }

    /// Takes the tab away and puts its right-hand neighbour in front, or the left one at the strip's end.
    pub fn close(&mut self, id: u32) -> Option<Tab> {
        let at = self.at(id)?;
        let tab = self.list.remove(at);
        if !tab.url.is_empty() {
            self.closed.push((at, tab.clone()));
            if self.closed.len() > CLOSED_KEPT {
                self.closed.remove(0);
            }
        }
        if self.active == Some(id) {
            self.active = self.beside(at);
        }
        if self.opened_after == Some(id) {
            self.opened_after = None;
        }
        Some(tab)
    }

    /* A TAB IN A WINDOW OF ITS OWN keeps its place here, which its page has left. */

    /// Tab `id` for a window of its own, whose place here it keeps; its neighbour is in front if it was. None where it is
    /// out already.
    pub fn take_out(&mut self, id: u32) -> Option<Tab> {
        let at = self.at(id).filter(|at| self.list[*at].window.is_none())?;
        let tab = self.list[at].clone();
        self.list[at].window = Some(Own::default());
        if self.active == Some(id) {
            self.active = self.beside(at);
        }
        Some(tab)
    }

    /// `tab` back from its window, where it stood or at `to`, and in front. A new tab that stands here alone goes: it was
    /// only there so that something was.
    pub fn put_back(&mut self, tab: Tab, to: Option<usize>) {
        let id = tab.id;
        let is_new = |tab: &Tab| tab.url.is_empty();
        if self.here().count() == 1 && self.here().all(is_new) {
            self.list
                .retain(|tab| tab.window.is_some() || !tab.url.is_empty());
        }
        match self.at(id) {
            Some(at) => {
                self.list[at] = Tab {
                    window: None,
                    pinned: self.list[at].pinned,
                    ..tab
                }
            }
            None => self.put(
                self.list.len(),
                Tab {
                    window: None,
                    ..tab
                },
            ),
        }
        if let Some(to) = to {
            self.move_to(id, to);
        }
        self.select(id);
    }

    /// `tab`, as the window it is in has it, at its place here. Whether that is another than was known.
    pub fn mirror(&mut self, tab: &Tab, own: Own) -> bool {
        let Some(held) = self.get_mut(tab.id).filter(|held| held.window.is_some()) else {
            return false;
        };
        let now = Tab {
            window: Some(own),
            pinned: held.pinned,
            ..tab.clone()
        };
        let moved = *held != now;
        *held = now;
        moved
    }

    /// A tab whose window was another strip's, at this one's end.
    pub fn stand_in(&mut self, tab: Tab) {
        self.list.push(Tab {
            window: Some(Own::default()),
            ..tab
        });
    }

    /// This strip goes, and the tabs in windows of their own stay in those.
    pub fn let_go(&mut self) {
        self.list.retain(|tab| tab.window.is_none());
    }

    /// The closed tabs, newest first: what Reopen offers by name.
    pub fn closed(&self) -> Vec<Tab> {
        self.closed
            .iter()
            .rev()
            .map(|(_, tab)| tab.clone())
            .collect()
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
            drawn: was.drawn,
            sandbox: was.sandbox,
            frame: was.frame,
            loading: was.drawn.is_none(),
            ..Tab::new(id, &was.url)
        };
        self.put(at, tab);
        self.active = Some(id);
        Some(was.id)
    }

    /// `tab` at place `at` of the strip, or as near to it as its own kind goes: the pinned ones first.
    fn put(&mut self, at: usize, tab: Tab) {
        let pinned = self.pinned();
        let at = if tab.pinned {
            at.min(pinned)
        } else {
            at.clamp(pinned, self.list.len())
        };
        self.list.insert(at, tab);
    }

    pub fn move_to(&mut self, id: u32, to: usize) {
        if let Some(at) = self.at(id) {
            let tab = self.list.remove(at);
            self.put(to, tab);
        }
    }

    /// Pinned after the ones pinned before it; let go, it is the first of the rest. A new tab has nothing to pin.
    pub fn pin(&mut self, id: u32, pinned: bool) {
        let Some(at) = self
            .at(id)
            .filter(|at| self.list[*at].pinned != pinned && !self.list[*at].url.is_empty())
        else {
            return;
        };
        let mut tab = self.list.remove(at);
        tab.pinned = pinned;
        self.put(self.pinned(), tab);
    }

    /// The tab `step` places along from the one in front, round the ends, past those in windows of their own.
    pub fn along(&self, step: isize) -> Option<u32> {
        let here: Vec<u32> = self.here().map(|tab| tab.id).collect();
        let at = here.iter().position(|id| Some(*id) == self.active)?;
        let count = isize::try_from(here.len()).ok()?;
        let next = (isize::try_from(at).ok()? + step).rem_euclid(count);
        here.get(usize::try_from(next).ok()?).copied()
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
        // One in a window of its own keeps its place, and that window its page.
        let mut out = three();
        out.open(Tab::new(4, ""));
        out.take_out(4);
        out.dropped(Some(4), files(5));
        assert_eq!(
            (ids(&out), out.active()),
            (vec![1, 2, 3, 4, 5, 6, 7], Some(5))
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
    fn tabs_come_back_asleep_with_the_same_one_in_front() {
        let mut tabs = three();
        tabs.select(2);
        let stands = Stands::default();
        let kept = tabs.kept(&stands).unwrap();
        let mut next = 20;
        let back = Tabs::restored(kept.clone(), true, || {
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

    #[test]
    fn a_tab_taken_out_keeps_its_place_and_is_passed_over_until_it_is_back() {
        let mut tabs = three();
        tabs.select(2);
        let out = tabs.take_out(2).unwrap();
        assert!(out.window.is_none(), "the window it goes to has it whole");
        assert_eq!((ids(&tabs), tabs.active()), (vec![1, 2, 3], Some(3)));
        assert_eq!(tabs.take_out(2), None, "out already");
        assert!(!tabs.select(2));
        assert_eq!((tabs.along(1), tabs.along(-1)), (Some(1), Some(1)));
        assert_eq!(tabs.nth(2), Some(2), "its place is still counted");
        // What it comes to in its window is seen here, and what it is on the strip stays.
        let moved = Tab {
            title: Some("Read".into()),
            ..out.clone()
        };
        tabs.pin(2, true);
        assert!(tabs.mirror(&moved, Own { front: true }));
        assert!(!tabs.mirror(&moved, Own { front: true }));
        assert!(tabs
            .get(2)
            .is_some_and(|tab| tab.pinned && tab.window == Some(Own { front: true })));
        assert!(!tabs.mirror(&Tab::new(1, "https://x.test/"), Own::default()));
        tabs.pin(2, false);
        tabs.put_back(moved, Some(2));
        assert_eq!((ids(&tabs), tabs.active()), (vec![1, 3, 2], Some(2)));
        assert!(tabs.get(2).is_some_and(|tab| tab.window.is_none()));
    }

    #[test]
    fn the_last_tab_taken_out_leaves_nothing_in_front_and_its_stand_in_goes_as_it_comes_back() {
        let mut tabs = Tabs::default();
        tabs.open(Tab::new(1, "https://1.test/"));
        let out = tabs.take_out(1).unwrap();
        assert_eq!(tabs.active(), None);
        tabs.open(Tab::new(2, ""));
        tabs.put_back(out.clone(), None);
        assert_eq!((ids(&tabs), tabs.active()), (vec![1], Some(1)));
        // Back on a strip that never had it, whose own page stays.
        let mut other = three();
        other.close(1);
        other.put_back(out, None);
        assert_eq!((ids(&other), other.active()), (vec![2, 3, 1], Some(1)));
    }

    #[test]
    fn closing_a_tab_in_a_window_of_its_own_is_undone_as_any_other() {
        let mut tabs = three();
        tabs.take_out(1);
        tabs.close(1);
        assert_eq!((ids(&tabs), tabs.active()), (vec![2, 3], Some(3)));
        assert_eq!(tabs.reopen(None, 5), Some(1));
        assert_eq!(ids(&tabs), vec![5, 2, 3]);
        assert!(tabs.get(5).is_some_and(|tab| tab.window.is_none()));
        tabs.take_out(2);
        tabs.let_go();
        assert_eq!(ids(&tabs), vec![5, 3]);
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
    fn a_dragged_tab_lands_where_it_was_let_go() {
        let mut tabs = three();
        tabs.move_to(1, 2);
        assert_eq!(ids(&tabs), vec![2, 3, 1]);
        tabs.move_to(1, 99);
        assert_eq!(ids(&tabs), vec![2, 3, 1]);
    }
}
