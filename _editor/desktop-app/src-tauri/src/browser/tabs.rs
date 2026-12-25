//! The tabs of one place the browser is drawn in (a window's page), with no window behind them: what opens where, what is
//! in front once a tab goes, and what comes back. Pure, so the rules a person's hands know are tested by value.

use super::session::Kept;
use serde::Serialize;

/// How many closed tabs are kept to bring back.
const CLOSED_KEPT: usize = 25;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Going {
    pub url: String,
    /// In milliseconds since 1970, as the host's own clock counts.
    pub since: u64,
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
    /// How much its page asked for and was not let have (blocker.rs).
    #[serde(skip_serializing_if = "is_none")]
    pub blocked: u32,
    /// The Chrome Web Store's page has no button of its own that works in it (extensions/store.rs).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub bare_store: bool,
    /// Its page's process died: nothing is drawn until it is reloaded.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub crashed: bool,
    /// An agent opened it (agent_access.rs).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub agent: bool,
    /// Held at the strip's start, drawn as its icon alone, and spared by "Close other tabs".
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub pinned: bool,
    /// Brought back from before (session.rs) and not looked at yet: its page is made when it is.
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
            loading: !url.is_empty(),
            ..Tab::default()
        }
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
    /// The tabs as they were kept, under ids of their own.
    pub fn restored(kept: Kept, mut id: impl FnMut() -> u32) -> Self {
        let list: Vec<Tab> = kept
            .tabs
            .into_iter()
            .map(|tab| Tab {
                id: id(),
                url: tab.url,
                title: tab.title,
                favicon: tab.favicon,
                pinned: tab.pinned,
                asleep: true,
                ..Tab::default()
            })
            .collect();
        Tabs {
            active: list
                .get(kept.active)
                .or_else(|| list.first())
                .map(|tab| tab.id),
            list,
            ..Tabs::default()
        }
    }

    /// What is kept of these tabs; of a place whose last one was just closed, that one.
    pub fn kept(&self) -> Option<Kept> {
        Kept::of(&self.list, self.active).or_else(|| {
            let (_, last) = self.closed.last().filter(|_| self.list.is_empty())?;
            Kept::of(std::slice::from_ref(last), Some(last.id))
        })
    }

    pub fn list(&self) -> &[Tab] {
        &self.list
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

    pub fn select(&mut self, id: u32) -> bool {
        if self.at(id).is_none() {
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
            self.active = self
                .list
                .get(at)
                .or_else(|| self.list.last())
                .map(|tab| tab.id);
        }
        if self.opened_after == Some(id) {
            self.opened_after = None;
        }
        Some(tab)
    }

    /// The closed tabs, newest first: what Reopen offers by name.
    pub fn closed(&self) -> Vec<Tab> {
        self.closed
            .iter()
            .rev()
            .map(|(_, tab)| tab.clone())
            .collect()
    }

    /// A closed tab, by the id it had or else the last one, back where it was and in front, under the id the caller gives.
    pub fn reopen(&mut self, which: Option<u32>, id: u32) -> bool {
        let kept = match which {
            Some(which) => self.closed.iter().position(|(_, tab)| tab.id == which),
            None => self.closed.len().checked_sub(1),
        };
        let Some((at, was)) = kept.map(|kept| self.closed.remove(kept)) else {
            return false;
        };
        let tab = Tab {
            title: was.title,
            favicon: was.favicon,
            pinned: was.pinned,
            ..Tab::new(id, &was.url)
        };
        self.put(at, tab);
        self.active = Some(id);
        true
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

    /// The tab `step` places along from the one in front, round the ends.
    pub fn along(&self, step: isize) -> Option<u32> {
        let at = self.at(self.active?)?;
        let count = isize::try_from(self.list.len()).ok()?;
        let next = (isize::try_from(at).ok()? + step).rem_euclid(count);
        self.list.get(usize::try_from(next).ok()?).map(|tab| tab.id)
    }

    /// The first tab, or the last where `step` goes back: where the strip is entered from beside it.
    pub fn end(&self, step: isize) -> Option<u32> {
        let tab = if step < 0 {
            self.list.last()
        } else {
            self.list.first()
        };
        tab.map(|tab| tab.id)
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
        assert!(tabs.reopen(None, 11));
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
        assert!(tabs.reopen(None, 5));
        assert_eq!(
            tabs.get(5).map(|tab| tab.url.as_str()),
            Some("https://3.test/")
        );
        assert!(tabs.reopen(Some(1), 6));
        assert_eq!((ids(&tabs), tabs.active()), (vec![6, 2, 5], Some(6)));
        assert!(!tabs.reopen(None, 7));
    }

    #[test]
    fn tabs_come_back_asleep_with_the_same_one_in_front() {
        let mut tabs = three();
        tabs.select(2);
        let kept = tabs.kept().unwrap();
        let mut next = 20;
        let back = Tabs::restored(kept.clone(), || {
            next += 1;
            next
        });
        assert_eq!((ids(&back), back.active()), (vec![21, 22, 23], Some(22)));
        assert!(back.list().iter().all(|tab| tab.asleep && !tab.loading));
        assert_eq!(back.kept(), Some(kept));
        // The last tab closed takes the window with it, and is what bringing the window back brings.
        let mut one = Tabs::default();
        one.open(Tab::new(1, "https://1.test/"));
        one.close(1);
        assert_eq!(
            one.kept().map(|kept| kept.tabs[0].url.clone()).as_deref(),
            Some("https://1.test/")
        );
        assert_eq!(Tabs::default().kept(), None);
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
    fn a_dragged_tab_lands_where_it_was_let_go() {
        let mut tabs = three();
        tabs.move_to(1, 2);
        assert_eq!(ids(&tabs), vec![2, 3, 1]);
        tabs.move_to(1, 99);
        assert_eq!(ids(&tabs), vec![2, 3, 1]);
    }
}
