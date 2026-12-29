//! A TAB NOBODY LOOKS AT KEEPS THE COMPUTER AT WORK (2026-12-29): a script that never ends, a miner, a page that came to
//! grief. The fan says so and not which tab it is, so its window does, in a row that puts it to sleep or goes to it
//! (web, local/browser/PageBusy.vue).
//!
//! One that uses half a processor or more for three minutes on end, by the kernel's own figures (engine/usage.rs), which is
//! where Chromium of our own draws the pages. Never one that plays, one that may use the camera or the microphone, which is a
//! call, an agent's, nor a sandbox's: those are at work for somebody. Of one page it is said once.

use super::permissions::{any_allowed, Permission};
use super::{address, rest, Browser, Host};
use serde::Serialize;
use std::collections::HashMap;
use tauri::{AppHandle, Manager};

/// The part of one processor that is much for a page nobody looks at.
const MUCH: f64 = 0.5;
/// How many minutes on end.
const ROUNDS: u8 = 3;

/// The tab it is said of.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Shown {
    tab: u32,
    /// It can be put to sleep, and is as it was when it is looked at again.
    rests: bool,
}

#[derive(Debug, Default)]
pub struct Busy {
    /// For how many rounds each was at it, by the page it is on.
    at_it: HashMap<u32, (String, u8)>,
    /// The pages it was said of, by their tabs.
    said: HashMap<u32, String>,
    now: Option<(Shown, String)>,
}

impl Busy {
    /// Another minute went by, in which the tabs in `used` used that much, each on its page. The one it is to be said of.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    fn round(&mut self, used: &[(u32, String, f64)]) -> Option<u32> {
        let mut at_it = HashMap::new();
        let mut worst: Option<(u32, f64)> = None;
        for (tab, page, part) in used.iter().filter(|(_, _, part)| *part >= MUCH) {
            let before = self.at_it.get(tab).filter(|(before, _)| before == page);
            let rounds = before.map_or(0, |(_, rounds)| *rounds).saturating_add(1);
            at_it.insert(*tab, (page.clone(), rounds));
            let is_news = rounds >= ROUNDS && self.said.get(tab) != Some(page);
            if is_news && worst.is_none_or(|(_, most)| *part > most) {
                worst = Some((*tab, *part));
            }
        }
        self.at_it = at_it;
        worst.map(|(tab, _)| tab)
    }

    fn say(&mut self, tab: u32, rests: bool, page: String) {
        self.said.insert(tab, page.clone());
        self.now = Some((Shown { tab, rests }, page));
    }

    /// What is said in `host`'s window: nothing of a tab that is looked at, went on to another page, or sleeps.
    pub fn shown(&self, host: &Host) -> Option<Shown> {
        let (shown, page) = self.now.as_ref()?;
        let tab = host.tabs.get(shown.tab)?;
        (tab.url == *page && !tab.asleep && !host.shows(tab.id)).then_some(*shown)
    }

    fn over(&mut self, tab: u32) {
        self.now.take_if(|(shown, _)| shown.tab == tab);
    }

    pub fn page_gone(&mut self, tab: u32) {
        self.over(tab);
        self.at_it.remove(&tab);
        self.said.remove(&tab);
    }
}

/// Whether there is a page that this could be said of.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn is_any(app: &AppHandle) -> bool {
    let browser = app.state::<Browser>();
    let hosts = browser.hosts();
    let is_any = |host: &Host| host.tabs.list().iter().any(|tab| is_idle(host, tab.id));
    hosts.values().any(is_any)
}

/// Whether nobody looks at tab `id` of `host`, a site's, and nobody has it at work. Pure.
fn is_idle(host: &Host, id: u32) -> bool {
    let is_sites = |tab: &super::tabs::Tab| {
        let is_there = !tab.asleep && !tab.crashed && !tab.loading;
        is_there && !tab.agent && tab.drawn.is_none() && address::web(&tab.url).is_some()
    };
    !host.shows(id) && host.tabs.get(id).is_some_and(is_sites)
}

/// Each page used that part of a processor in the last minute.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn heard(app: &AppHandle, used: &HashMap<u32, f64>) {
    let calls = [Permission::Camera, Permission::Microphone];
    let browser = app.state::<Browser>();
    let mut idle: Vec<(u32, String, f64)> = {
        let hosts = browser.hosts();
        let playing = browser.playing();
        let of = |(id, part): (&u32, &f64)| {
            let host = hosts.values().find(|host| host.has(*id))?;
            let is_its = is_idle(host, *id) && !playing.is_going(*id);
            let tab = host.tabs.get(*id).filter(|_| is_its)?;
            Some((*id, tab.url.clone(), *part))
        };
        used.iter().filter_map(of).collect()
    };
    idle.retain(|(id, url, _)| !any_allowed(app, *id, url, &calls));
    let Some(id) = browser.busy().round(&idle) else {
        return;
    };
    let page = idle.into_iter().find(|(tab, ..)| *tab == id);
    let Some((_, page, _)) = page else { return };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let rests = rest::could(&app, id).await;
        app.state::<Browser>().busy().say(id, rests, page);
        super::tell_of(&app, id);
    });
}

/// What was said of tab `id` is taken away, and with `rests` the tab put to sleep. One that has something against it by now
/// comes to the front, where the person sees what.
pub fn answered(app: &AppHandle, id: u32, rests: bool) {
    app.state::<Browser>().busy().over(id);
    super::tell_of(app, id);
    if !rests {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let label = app
            .state::<Browser>()
            .with_host_of(id, |label, _| label.to_string());
        let Some(label) = label else { return };
        if rest::let_rest(&app, id).await.is_none() {
            super::act_on(&app, &label, super::Act::Select { id });
        }
    });
}

#[cfg(test)]
mod tests {
    use super::super::tabs::{Drawn, Tab};
    use super::*;

    fn used(tab: u32, page: &str, part: f64) -> (u32, String, f64) {
        (tab, page.to_string(), part)
    }

    #[test]
    fn it_is_said_of_a_page_that_goes_on_for_three_minutes_and_once() {
        let mut busy = Busy::default();
        let round = [used(1, "a", 0.9), used(2, "b", 0.2)];
        assert_eq!([busy.round(&round), busy.round(&round)], [None, None]);
        assert_eq!(busy.round(&round), Some(1));
        busy.say(1, true, "a".into());
        assert_eq!(busy.round(&round), None);
        // On another page it is another.
        let other = [used(1, "c", 0.6)];
        assert_eq!([busy.round(&other), busy.round(&other)], [None, None]);
        assert_eq!(busy.round(&other), Some(1));
    }

    #[test]
    fn one_that_rests_a_minute_begins_again_and_the_worst_comes_first() {
        let mut busy = Busy::default();
        let both = [used(1, "a", 0.6), used(2, "b", 1.7)];
        busy.round(&both);
        busy.round(&both[1..]);
        assert_eq!(busy.round(&both), Some(2));
        busy.say(2, false, "b".into());
        assert_eq!(busy.round(&both), None, "the other has two behind it");
        assert_eq!(busy.round(&both), Some(1));
    }

    #[test]
    fn nothing_is_said_once_it_is_looked_at_or_gone_on_or_sleeps() {
        let host = |change: fn(&mut Host)| {
            let mut host = Host::default();
            for id in [1, 2] {
                let tab = Tab::new(id, "https://a.test/");
                host.tabs.open(Tab {
                    loading: false,
                    ..tab
                });
            }
            change(&mut host);
            host
        };
        let mut busy = Busy::default();
        busy.say(1, true, "https://a.test/".into());
        let said = Some(Shown {
            tab: 1,
            rests: true,
        });
        assert_eq!(busy.shown(&host(|_| ())), said);
        for change in [
            (|host: &mut Host| {
                host.tabs.select(1);
            }) as fn(&mut Host),
            |host| host.tabs.get_mut(1).unwrap().url = "https://b.test/".into(),
            |host| host.tabs.get_mut(1).unwrap().asleep = true,
        ] {
            assert_eq!(busy.shown(&host(change)), None);
        }
        busy.page_gone(1);
        assert_eq!(busy.shown(&host(|_| ())), None);
    }

    #[test]
    fn a_tab_somebody_is_at_work_in_is_let_be() {
        let mut host = Host::default();
        for id in 1..=2 {
            host.tabs.open(Tab {
                loading: false,
                ..Tab::new(id, "https://a.test/")
            });
        }
        assert!(is_idle(&host, 1) && !is_idle(&host, 2), "one is in front");
        for change in [
            (|tab: &mut Tab| tab.agent = true) as fn(&mut Tab),
            |tab| tab.drawn = Some(Drawn::Editor),
            |tab| tab.asleep = true,
            |tab| tab.url = "file:///a.pdf".into(),
        ] {
            let mut tab = Tab {
                loading: false,
                ..Tab::new(1, "https://a.test/")
            };
            change(&mut tab);
            *host.tabs.get_mut(1).unwrap() = tab;
            assert!(!is_idle(&host, 1));
        }
    }
}
