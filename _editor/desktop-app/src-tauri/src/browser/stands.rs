//! WHAT A TAB IS WHILE NO PAGE SHOWS IT: where it has been and can go on to, how far its page was read, and what was typed
//! in it and not sent. A page is only what draws a tab. It goes with the app, with a crash, or because nobody looked at it
//! for long (rest.rs), and the tab comes back from this.
//!
//! - WHERE IT HAS BEEN is the engine's own list, which goes with the page, between what came before that page was made and
//!   what it had gone back from. Past its engine's list a tab is made anew on the address there ([`Trail::step`]).
//! - HOW IT STANDS its page says as it changes (`@intentic/page-looks`, stands/standing.ts): never a secret, and only what
//!   the person typed themselves.
//! - WHAT THE SITE KEEPS FOR THE TAB ALONE (`sessionStorage`), a sign-in often, is held here in memory while the page is
//!   away and written nowhere.
//!
//! Kept by the tab's id, which its place on a strip and the window it was taken out to share. A private window's is not.

use super::address;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::time::Instant;

/// How far back and forward a tab's list is kept past its page's end, as browsers keep it.
pub const BACK: usize = 25;
pub const FORWARD: usize = 10;
/// Of how many of those it is kept how they stood.
const PAST: usize = 12;

/// How a page stands, in the words of its own script.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Stood {
    scroll: [f64; 2],
    #[serde(skip_serializing_if = "Vec::is_empty")]
    parts: Vec<Part>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    fields: Vec<Field>,
}

/// A part of a page that scrolls by itself.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Part {
    at: String,
    scroll: [f64; 2],
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Field {
    at: String,
    value: Typed,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
enum Typed {
    Text(String),
    Ticked(bool),
    /// The rows picked of a list.
    Picked(Vec<u32>),
}

/// What is kept of a tab past the app's end, beside its address (session.rs).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Kept {
    /// Oldest first.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    back: Vec<String>,
    /// The nearest first.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    forward: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    stood: Option<Stood>,
    /// How others of its pages stood, each by its address, the one left last at the end.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    past: Vec<(String, Stood)>,
}

impl Kept {
    pub fn is_empty(&self) -> bool {
        *self == Kept::default()
    }

    pub fn forget(&mut self, is_gone: &impl Fn(&str) -> bool) {
        self.back.retain(|stop| !is_gone(stop));
        self.forward.retain(|stop| !is_gone(stop));
        self.past.retain(|(page, _)| !is_gone(page));
    }

    /// For a tab at `url`: nothing of how the site's pages stood.
    pub fn cleared(&mut self, url: &str, is_of_site: &impl Fn(&str) -> bool) {
        if is_of_site(url) {
            self.stood = None;
        }
        self.past.retain(|(page, _)| !is_of_site(page));
    }
}

#[derive(Debug, Clone, Default, PartialEq)]
struct Trail {
    /// Before the page there is was made.
    before: Vec<String>,
    /// The engine's own list, and where in it the page is.
    list: Vec<String>,
    at: usize,
    after: Vec<String>,
}

impl Trail {
    /// The engine's list as it is now.
    fn heard(&mut self, list: Vec<String>, at: usize) {
        if list.is_empty() {
            return;
        }
        // It went on from the page it was made on: what the tab had gone back from is no longer ahead.
        if list.len() > 1 {
            self.after.clear();
        }
        self.at = at.min(list.len() - 1);
        self.list = list;
    }

    fn whole(&self) -> (Vec<String>, usize) {
        let all = [&self.before, &self.list, &self.after];
        (
            all.into_iter().flatten().cloned().collect(),
            self.before.len() + self.at,
        )
    }

    /// The page is to be made on stop `to` of the whole list, with an engine's list of its own.
    fn made_on(&mut self, to: usize) {
        let (mut all, _) = self.whole();
        if to < all.len() {
            let after = all.split_off(to + 1);
            let here = all.pop();
            *self = Trail {
                before: all,
                list: here.into_iter().collect(),
                at: 0,
                after,
            };
        }
    }

    /// Whether there is a stop back and forward of this one.
    fn ways(&self) -> (bool, bool) {
        let (all, at) = self.whole();
        (at > 0, at + 1 < all.len())
    }

    /// The stop one step along, by its place in the whole list, where the engine's own has none there.
    fn past(&self, forward: bool) -> Option<(usize, String)> {
        let own = if forward {
            self.at + 1 < self.list.len()
        } else {
            self.at > 0
        };
        if own {
            return None;
        }
        let (all, at) = self.whole();
        let to = if forward { at + 1 } else { at.checked_sub(1)? };
        Some((to, all.get(to)?.clone()))
    }
}

#[derive(Debug, Clone, Default)]
struct Held {
    trail: Trail,
    /// The page that said how it stands, and how.
    stood: Option<(String, Stood)>,
    /// How its pages before that one stood, the one left last at the end.
    past: Vec<(String, Stood)>,
    unsent: bool,
    /// What its site kept for it, while its page is away.
    storage: Vec<(String, String)>,
    /// Its page is to be given all this as it begins.
    comes: bool,
    /// Its page has something that would end with it: a window it opened, or a download, on an engine that has it so.
    is_busy: bool,
    /// When an agent last had something from its page.
    used: Option<Instant>,
    is_missing: bool,
}

impl Held {
    /// The page it is on is no longer the one that said how it stands.
    fn leaves(&mut self) {
        if let Some((page, stood)) = self.stood.take() {
            self.past.retain(|(other, _)| !same(other, &page));
            if stood != Stood::default() {
                self.past.push((page, stood));
            }
            let over = self.past.len().saturating_sub(PAST);
            self.past.drain(..over);
        }
    }
}

#[derive(Debug, Default)]
pub struct Stands {
    tabs: HashMap<u32, Held>,
}

/// Whether two addresses are one page, whatever part of it each names.
pub(super) fn same(one: &str, other: &str) -> bool {
    let page = |url: &str| url.split('#').next().unwrap_or_default().to_string();
    page(one) == page(other)
}

impl Stands {
    /// Tab `id`'s page said how it stands. Whether that is something new to keep.
    pub fn said(&mut self, id: u32, page: String, stood: Stood, unsent: bool) -> bool {
        let held = self.tabs.entry(id).or_default();
        held.unsent = unsent;
        if held
            .stood
            .as_ref()
            .is_some_and(|(before, _)| !same(before, &page))
        {
            held.leaves();
        }
        held.past.retain(|(other, _)| !same(other, &page));
        let next = Some((page, stood));
        let new = held.stood != next;
        held.stood = next;
        new
    }

    /// Whether tab `id`'s page, at `url`, has said that nothing typed in it waits to be sent, and where it has been is known.
    pub fn is_settled(&self, id: u32, url: &str) -> bool {
        self.tabs.get(&id).is_some_and(|held| {
            let here = held.trail.list.get(held.trail.at);
            !held.unsent
                && !held.is_busy
                && here.is_some_and(|here| same(here, url))
                && held.stood.as_ref().is_some_and(|(page, _)| same(page, url))
        })
    }

    /// Tab `id`'s page is not to be let go of until it is another.
    pub fn busy(&mut self, id: u32) {
        self.tabs.entry(id).or_default().is_busy = true;
    }

    /// Tab `id`'s engine has this list now. Which ways it can go.
    pub fn listed(&mut self, id: u32, list: Vec<String>, at: usize) -> (bool, bool) {
        let trail = &mut self.tabs.entry(id).or_default().trail;
        trail.heard(list, at);
        trail.ways()
    }

    /// Which ways tab `id` can go, where anything is known of where it has been.
    pub fn ways(&self, id: u32) -> Option<(bool, bool)> {
        self.tabs.get(&id).map(|held| held.trail.ways())
    }

    pub fn knows(&self, id: u32) -> bool {
        self.tabs.contains_key(&id)
    }

    /// Whether tab `id` can go back and forward past the ends of its engine's list.
    pub fn beyond(&self, id: u32) -> (bool, bool) {
        self.tabs.get(&id).map_or((false, false), |held| {
            (!held.trail.before.is_empty(), !held.trail.after.is_empty())
        })
    }

    /// The address a step of tab `id` leads to where its engine's list has none there: another page is to be made on it.
    pub fn past(&self, id: u32, forward: bool) -> Option<String> {
        self.tabs.get(&id)?.trail.past(forward).map(|(_, url)| url)
    }

    /// Tab `id` goes that step, `storage` being what the site there kept for it, where that is not what is held.
    pub fn step(
        &mut self,
        id: u32,
        forward: bool,
        storage: Option<Vec<(String, String)>>,
    ) -> Option<String> {
        let held = self.tabs.get_mut(&id)?;
        let (to, url) = held.trail.past(forward)?;
        held.trail.made_on(to);
        held.leaves();
        let at = held.past.iter().position(|(page, _)| same(page, &url));
        held.stood = at.map(|at| held.past.remove(at));
        (held.unsent, held.comes) = (false, true);
        if let Some(storage) = storage {
            held.storage = storage;
        }
        Some(url)
    }

    /// Tab `id`, which has no page, goes on to `url`, and has nothing ahead of it there. Which ways it can go.
    pub fn went(&mut self, id: u32, url: &str) -> (bool, bool) {
        let held = self.tabs.entry(id).or_default();
        let (mut all, at) = held.trail.whole();
        all.truncate(at + 1);
        let is_same = |stop: &String| address::origin(stop) == address::origin(url);
        if !all.last().is_some_and(is_same) {
            held.storage.clear();
        }
        held.trail = Trail {
            before: all,
            list: vec![url.to_string()],
            ..Trail::default()
        };
        held.leaves();
        held.past.retain(|(page, _)| !same(page, url));
        (held.unsent, held.comes) = (false, true);
        held.trail.ways()
    }

    pub fn used(&mut self, id: u32) {
        self.tabs.entry(id).or_default().used = Some(Instant::now());
    }

    pub fn used_at(&self, id: u32) -> Option<Instant> {
        self.tabs.get(&id)?.used
    }

    /// Tab `id`'s page is made now, and begins a list of its own.
    pub fn made(&mut self, id: u32) {
        if let Some(held) = self.tabs.get_mut(&id) {
            let (_, at) = held.trail.whole();
            held.trail.made_on(at);
            held.is_busy = false;
        }
    }

    /// Tab `was` goes on as `now`, its page yet to be made, as a closed one does that is opened again. Which ways it can go.
    pub fn goes_on_as(&mut self, was: u32, now: u32) -> (bool, bool) {
        let Some(mut held) = self.tabs.remove(&was) else {
            return (false, false);
        };
        held.comes = held.stood.is_some();
        let ways = held.trail.ways();
        self.tabs.insert(now, held);
        ways
    }

    /// Tab `id`'s page is let go of, with what its site kept for it.
    pub fn rests(&mut self, id: u32, storage: Vec<(String, String)>) {
        let held = self.tabs.entry(id).or_default();
        held.storage = storage;
        held.comes = true;
    }

    /// What tab `id`'s page, about to be made at `url`, is given as it begins (standing.ts `Came`).
    pub fn comes(&self, id: u32, url: &str) -> Option<Value> {
        let held = self.tabs.get(&id).filter(|held| held.comes)?;
        let stood = held.stood.as_ref().filter(|(page, _)| same(page, url));
        // Each part of it said, none of them left out as the file leaves out what is empty.
        let stood = stood.map(|(_, stood)| {
            json!({ "scroll": stood.scroll, "parts": stood.parts, "fields": stood.fields })
        });
        Some(json!({ "page": url, "storage": held.storage, "stood": stood }))
    }

    /// Tab `id`'s page has begun. Whether it had been given anything, which no page after it is to be.
    pub fn came(&mut self, id: u32) -> bool {
        self.tabs.get_mut(&id).is_some_and(|held| {
            held.storage.clear();
            std::mem::take(&mut held.comes)
        })
    }

    /// What is kept of tab `id`, on `url` now, past the app's end.
    pub fn kept(&self, id: u32, url: &str) -> Kept {
        let Some(held) = self.tabs.get(&id) else {
            return Kept::default();
        };
        let (mut back, at) = held.trail.whole();
        let mut forward = back.split_off((at + 1).min(back.len()));
        back.pop();
        forward.truncate(FORWARD);
        let stood = held.stood.as_ref();
        let back = back.split_off(back.len().saturating_sub(BACK));
        let is_listed = |page: &str| back.iter().chain(&forward).any(|stop| same(stop, page));
        let past = held.past.iter().filter(|(page, _)| is_listed(page));
        Kept {
            past: past.cloned().collect(),
            back,
            forward,
            stood: stood
                .filter(|(page, stood)| same(page, url) && *stood != Stood::default())
                .map(|(_, stood)| stood.clone()),
        }
    }

    /// Tab `id`, on `url`, is as it was `kept`, its page yet to be made. Which ways it can go.
    pub fn restored(&mut self, id: u32, url: &str, kept: Kept) -> (bool, bool) {
        let held = Held {
            trail: Trail {
                before: kept.back,
                list: vec![url.to_string()],
                at: 0,
                after: kept.forward,
            },
            comes: kept.stood.is_some(),
            stood: kept.stood.map(|stood| (url.to_string(), stood)),
            past: kept.past,
            ..Held::default()
        };
        let ways = held.trail.ways();
        self.tabs.insert(id, held);
        ways
    }

    /// Takes out of every list what `is_gone`: what the person had forgotten is no way back either.
    pub fn forget(&mut self, is_gone: impl Fn(&str) -> bool) {
        for held in self.tabs.values_mut() {
            held.trail.before.retain(|stop| !is_gone(stop));
            held.trail.after.retain(|stop| !is_gone(stop));
            held.past.retain(|(page, _)| !is_gone(page));
        }
    }

    /// The person had what a site keeps here cleared: what was typed in its pages, and what it kept for a tab, with it. Of
    /// a tab, by its number, and a page.
    pub fn cleared(&mut self, is_of_site: impl Fn(u32, &str) -> bool) {
        for (tab, held) in &mut self.tabs {
            held.past.retain(|(page, _)| !is_of_site(*tab, page));
            if held
                .stood
                .as_ref()
                .is_some_and(|(page, _)| is_of_site(*tab, page))
            {
                held.stood = None;
                held.storage.clear();
            }
        }
    }

    /// Only the tabs that `are` still there, on a strip or to be reopened. One that is not goes the second time it is not:
    /// a window brought back has its tabs here a moment before it has them itself.
    pub fn keep(&mut self, are: impl Fn(u32) -> bool) {
        self.tabs.retain(|id, held| {
            let was_missing = std::mem::replace(&mut held.is_missing, !are(*id));
            !(held.is_missing && was_missing)
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stop(name: &str) -> String {
        format!("https://{name}.test/")
    }

    fn stops(names: &[&str]) -> Vec<String> {
        names.iter().map(|name| stop(name)).collect()
    }

    fn step(stands: &mut Stands, forward: bool) -> Option<String> {
        let to = stands.past(1, forward);
        assert_eq!(stands.step(1, forward, Some(Vec::new())), to);
        to
    }

    fn stood(top: f64) -> Stood {
        Stood {
            scroll: [0.0, top],
            ..Stood::default()
        }
    }

    #[test]
    fn a_tab_goes_past_its_engines_list_to_where_it_was_before_its_page_was_made() {
        let mut stands = Stands::default();
        assert_eq!(stands.listed(1, stops(&["a", "b", "c"]), 1), (true, true));
        assert_eq!(stands.beyond(1), (false, false), "all of it the engine's");
        assert_eq!(step(&mut stands, false), None, "the engine's own to take");
        // Its page is let go of and made again: the engine begins at b.
        stands.made(1);
        assert_eq!(stands.listed(1, stops(&["b"]), 0), (true, true));
        assert_eq!(step(&mut stands, false).as_deref(), Some("https://a.test/"));
        assert_eq!(stands.beyond(1), (false, true));
        assert_eq!(step(&mut stands, false), None, "the first of them all");
        assert_eq!(step(&mut stands, true).as_deref(), Some("https://b.test/"));
        assert_eq!(step(&mut stands, true).as_deref(), Some("https://c.test/"));
        assert_eq!(step(&mut stands, true), None);
        assert_eq!(stands.beyond(1), (true, false));
    }

    #[test]
    fn going_on_from_where_it_was_brought_back_leaves_nothing_ahead() {
        let mut stands = Stands::default();
        stands.listed(1, stops(&["a", "b", "c"]), 1);
        stands.made(1);
        assert_eq!(stands.listed(1, stops(&["b", "x"]), 1), (true, false));
        // Back in the engine's list first, and then past it, with what it went on to ahead.
        stands.listed(1, stops(&["b", "x"]), 0);
        assert_eq!(step(&mut stands, false).as_deref(), Some("https://a.test/"));
        assert_eq!(step(&mut stands, true).as_deref(), Some("https://b.test/"));
        assert_eq!(step(&mut stands, true).as_deref(), Some("https://x.test/"));
    }

    #[test]
    fn a_page_gone_back_to_stands_as_it_was_left() {
        let mut stands = Stands::default();
        let page = |name: &str| stop(name);
        stands.said(1, page("a"), stood(700.0), false);
        stands.said(1, page("b"), stood(0.0), false);
        stands.said(1, page("b"), stood(90.0), true);
        stands.listed(1, stops(&["a", "b"]), 1);
        let kept = stands.kept(1, &page("b"));
        let mut next = Stands::default();
        next.restored(1, &page("b"), kept);
        assert_eq!(step(&mut next, false), Some(page("a")));
        let comes = next.comes(1, &page("a")).unwrap();
        assert_eq!(comes["stood"]["scroll"], json!([0.0, 700.0]));
        assert_eq!(step(&mut next, true), Some(page("b")));
        let comes = next.comes(1, &page("b")).unwrap();
        assert_eq!(comes["stood"]["scroll"], json!([0.0, 90.0]));
        // A site cleared is one that never was read.
        next.cleared(|_, url| url.contains("a.test"));
        step(&mut next, false);
        assert_eq!(next.comes(1, &page("a")).unwrap()["stood"], Value::Null);
    }

    #[test]
    fn what_is_kept_comes_back_and_not_a_list_without_end() {
        let mut stands = Stands::default();
        let long: Vec<String> = (0..60).map(|at| stop(&at.to_string())).collect();
        stands.listed(1, long, 40);
        stands.said(1, "https://40.test/#part".into(), stood(300.0), false);
        let kept = stands.kept(1, "https://40.test/");
        assert_eq!((kept.back.len(), kept.forward.len()), (BACK, FORWARD));
        assert_eq!(kept.back.last(), Some(&stop("39")));
        assert_eq!(kept.forward.first(), Some(&stop("41")));
        let text = serde_json::to_string(&kept).unwrap();
        let read: Kept = serde_json::from_str(&text).unwrap();
        assert_eq!(read, kept);

        let mut next = Stands::default();
        assert_eq!(next.restored(7, "https://40.test/", read), (true, true));
        assert_eq!(next.kept(7, "https://40.test/"), kept);
        let comes = next.comes(7, "https://40.test/").unwrap();
        assert_eq!(
            comes["stood"],
            json!({ "scroll": [0.0, 300.0], "parts": [], "fields": [] }),
            "whole, as the page's script reads it"
        );
        assert!(next.came(7));
        assert_eq!(next.comes(7, "https://40.test/"), None, "once");
    }

    #[test]
    fn how_a_page_stood_is_not_said_of_the_next_one() {
        let mut stands = Stands::default();
        stands.said(1, "https://a.test/".into(), stood(300.0), false);
        assert!(!stands.is_settled(1, "https://a.test/"), "been nowhere");
        stands.listed(1, vec!["https://a.test/#b".into()], 0);
        assert!(stands.is_settled(1, "https://a.test/#b"));
        stands.busy(1);
        assert!(!stands.is_settled(1, "https://a.test/#b"));
        stands.made(1);
        assert!(!stands.is_settled(1, "https://a.test/next"));
        assert!(stands.kept(1, "https://a.test/next").is_empty());
        assert!(!stands.is_settled(2, "https://a.test/"), "it never said");
        stands.said(1, "https://a.test/".into(), stood(300.0), true);
        assert!(!stands.is_settled(1, "https://a.test/"));
        // At the top and with nothing typed there is nothing to keep.
        stands.said(1, "https://a.test/".into(), stood(0.0), false);
        assert!(stands.kept(1, "https://a.test/").is_empty());
    }

    #[test]
    fn what_a_site_kept_for_the_tab_is_given_back_once_and_never_written() {
        let mut stands = Stands::default();
        stands.said(1, "https://a.test/".into(), stood(5.0), false);
        assert_eq!(stands.comes(1, "https://a.test/"), None, "it never left");
        stands.rests(1, vec![("token".into(), "s3cret".into())]);
        let comes = stands.comes(1, "https://a.test/").unwrap();
        assert_eq!(comes["storage"], json!([["token", "s3cret"]]));
        let kept = serde_json::to_string(&stands.kept(1, "https://a.test/")).unwrap();
        assert!(!kept.contains("s3cret"));
        assert!(stands.came(1));
        assert!(!stands.came(1));
    }

    #[test]
    fn a_tab_with_no_page_goes_on_and_comes_back_with_what_its_site_kept() {
        let mut stands = Stands::default();
        stands.listed(1, stops(&["a", "b", "c"]), 1);
        stands.said(1, stop("b"), stood(40.0), false);
        stands.rests(1, vec![("cart".into(), "3".into())]);
        stands.made(1);
        assert_eq!(stands.went(1, "https://b.test/next"), (true, false));
        let storage = |stands: &Stands, url: &str| stands.comes(1, url).unwrap()["storage"].clone();
        assert_eq!(
            storage(&stands, "https://b.test/next"),
            json!([["cart", "3"]])
        );
        assert_eq!(stands.past(1, false), Some(stop("b")));
        stands.step(1, false, None);
        let comes = stands.comes(1, &stop("b")).unwrap();
        assert_eq!(comes["storage"], json!([["cart", "3"]]));
        assert_eq!(comes["stood"]["scroll"], json!([0.0, 40.0]));
        // Nothing of it is another site's.
        stands.went(1, &stop("d"));
        assert_eq!(storage(&stands, &stop("d")), json!([]));
        assert_eq!(stands.kept(1, &stop("d")).back, stops(&["a", "b"]));
    }

    #[test]
    fn what_was_forgotten_is_no_way_back_and_what_a_script_says_is_read() {
        let mut stands = Stands::default();
        stands.listed(1, stops(&["a", "b", "c"]), 1);
        stands.made(1);
        stands.forget(|url| url.contains("a.test"));
        assert_eq!(stands.beyond(1), (false, true));
        let said = r#"{"scroll":[0,12],"parts":[{"at":"[id=\"x\"]","scroll":[0,4]}],"fields":[{"at":"a","value":"t"},{"at":"b","value":true},{"at":"c","value":[1,2]}]}"#;
        let read: Stood = serde_json::from_str(said).unwrap();
        assert_eq!(read.fields.len(), 3);
        stands.keep(|id| id != 1);
        assert_eq!(stands.beyond(1), (false, true), "missing once");
        stands.keep(|id| id != 1);
        assert_eq!(stands.beyond(1), (false, false));
    }
}
