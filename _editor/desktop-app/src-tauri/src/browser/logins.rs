//! A SITE THAT ASKS FOR A NAME AND A PASSWORD ITSELF (HTTP's own sign-in: a router, a printer, a site still being built), or
//! the proxy on the way to one. The engine of our own says so (engine.rs), and the person answers in a row under the address
//! bar (the web's PageLogin.vue); WebKitGTK and WebView2 each draw a dialog of theirs.
//!
//! What they type goes to that engine and is kept nowhere else. The engine gives it to the site again until it ends.

use super::address::origin;
use super::{tell, view, Browser};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

/// What the person typed. It has no `Debug`, so nothing can print it.
#[derive(Clone, Deserialize)]
pub struct Given {
    pub name: String,
    pub password: String,
}

pub type Answer = Box<dyn FnOnce(Option<Given>) + Send>;

/// One that waits on the person.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Login {
    id: u32,
    #[serde(skip)]
    tab: u32,
    /// Who asks: a site by its origin, or a proxy by its host.
    site: String,
    proxy: bool,
    /// What is typed goes there for anybody on the way to read.
    open: bool,
    /// The last answer did not do.
    again: bool,
}

#[derive(Default)]
pub struct Logins {
    waiting: Vec<(Login, Answer)>,
    /// Which tabs were given something for whom, and have gone nowhere since.
    given: Vec<(u32, String)>,
}

impl Logins {
    /// The one a tab has waited on longest.
    pub fn of(&self, tab: u32) -> Option<&Login> {
        let mut waiting = self.waiting.iter().map(|(login, _)| login);
        waiting.find(|login| login.tab == tab)
    }

    fn add(&mut self, id: u32, tab: u32, site: String, proxy: bool, answer: Answer) {
        let login = Login {
            id,
            tab,
            open: !proxy && is_open(&site),
            again: self.given.iter().any(|(of, to)| *of == tab && *to == site),
            site,
            proxy,
        };
        self.waiting.push((login, answer));
    }

    /// Everything `id`'s tab waits on from whom it is about: each picture of a page asks by itself.
    fn take(&mut self, id: u32, is_given: bool) -> Vec<Answer> {
        let Some((of, to)) = self
            .waiting
            .iter()
            .find_map(|(login, _)| (login.id == id).then(|| (login.tab, login.site.clone())))
        else {
            return Vec::new();
        };
        let answers = self.split(|login| login.tab == of && login.site == to);
        self.given.retain(|known| *known != (of, to.clone()));
        if is_given {
            self.given.push((of, to));
        }
        answers
    }

    /// `tab` stands on `site` now, or is gone.
    fn moved(&mut self, tab: u32, site: Option<&str>) -> Vec<Answer> {
        self.given.retain(|(of, _)| *of != tab);
        self.split(|login| {
            login.tab == tab
                && (site.is_none() || !login.proxy && Some(login.site.as_str()) != site)
        })
    }

    fn split(&mut self, goes: impl Fn(&Login) -> bool) -> Vec<Answer> {
        let (gone, stays) = std::mem::take(&mut self.waiting)
            .into_iter()
            .partition(|(login, _)| goes(login));
        self.waiting = stays;
        let gone: Vec<(Login, Answer)> = gone;
        gone.into_iter().map(|(_, answer)| answer).collect()
    }
}

/// Whether `site` is reached with nothing hidden from who is on the way; there is no way to this computer itself. Pure.
fn is_open(site: &str) -> bool {
    tauri::Url::parse(site).is_ok_and(|url| {
        let is_here = match url.host() {
            Some(url::Host::Domain(name)) => name == "localhost" || name.ends_with(".localhost"),
            Some(url::Host::Ipv4(at)) => at.is_loopback(),
            Some(url::Host::Ipv6(at)) => at.is_loopback(),
            None => false,
        };
        url.scheme() == "http" && !is_here
    })
}

/// `tab`'s page is not let on by `from`, a site's address or a proxy's host, without a name and a password.
pub fn asked(app: &AppHandle, tab: u32, from: &str, proxy: bool, answer: Answer) {
    let browser = app.state::<Browser>();
    let site = if proxy {
        Some(from.to_string())
    } else {
        origin(from)
    };
    let label = browser.with_host_of(tab, |label, host| {
        (label.to_string(), host.tab() == Some(tab))
    });
    let (Some(site), Some((label, is_in_front))) = (site, label) else {
        return answer(None);
    };
    let id = browser.id();
    browser.logins().add(id, tab, site, proxy, answer);
    tell(app, &label);
    // They are typed on the browser's own page.
    if let Some(host) = view::of(app, &label).filter(|_| is_in_front) {
        host.set_focus();
    }
}

/// The person answered `id`, one of a tab of `label`'s, or wants none of it.
pub fn answered(app: &AppHandle, label: &str, id: u32, given: Option<&Given>) {
    let browser = app.state::<Browser>();
    let tab = {
        let logins = browser.logins();
        let mut waiting = logins.waiting.iter();
        waiting.find_map(|(login, _)| (login.id == id).then_some(login.tab))
    };
    let is_its = |tab| browser.with_host_of(tab, |held, _| held == label) == Some(true);
    if !tab.is_some_and(is_its) {
        // It left with its page.
        return;
    }
    let answers = browser.logins().take(id, given.is_some());
    for answer in answers {
        answer(given.cloned());
    }
    tell(app, label);
}

/// `tab` stands at `page` now, or is gone: whoever asked elsewhere is told nothing.
pub fn moved(app: &AppHandle, tab: u32, page: Option<&str>) {
    let site = page.and_then(origin);
    let left = app.state::<Browser>().logins().moved(tab, site.as_deref());
    for answer in left {
        answer(None);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::{channel, Receiver};

    const ROUTER: &str = "http://192.168.0.1";

    fn asks(logins: &mut Logins, id: u32, tab: u32, site: &str) -> Receiver<bool> {
        let (say, heard) = channel();
        let answer: Answer = Box::new(move |given| say.send(given.is_some()).unwrap());
        logins.add(id, tab, site.to_string(), false, answer);
        heard
    }

    fn answer(answers: Vec<Answer>, is_given: bool) {
        for answer in answers {
            answer(is_given.then(|| Given {
                name: "admin".into(),
                password: "s".into(),
            }));
        }
    }

    #[test]
    fn one_answer_is_for_all_a_page_asks_of_a_site() {
        let mut logins = Logins::default();
        let page = asks(&mut logins, 1, 7, ROUTER);
        let picture = asks(&mut logins, 2, 7, ROUTER);
        let other = asks(&mut logins, 3, 8, ROUTER);
        assert!(!logins.of(7).unwrap().again);
        answer(logins.take(1, true), true);
        assert_eq!((page.recv(), picture.recv()), (Ok(true), Ok(true)));
        assert!(other.try_recv().is_err() && logins.of(7).is_none());
    }

    #[test]
    fn one_that_did_not_do_is_said_until_the_tab_goes_on() {
        let mut logins = Logins::default();
        let _first = asks(&mut logins, 1, 7, ROUTER);
        answer(logins.take(1, true), true);
        let _second = asks(&mut logins, 2, 7, ROUTER);
        assert!(logins.of(7).unwrap().again);
        answer(logins.take(2, false), false);
        let _third = asks(&mut logins, 3, 7, ROUTER);
        assert!(!logins.of(7).unwrap().again);
        answer(logins.take(3, true), true);
        logins.moved(7, Some(ROUTER));
        let _fourth = asks(&mut logins, 4, 7, ROUTER);
        assert!(!logins.of(7).unwrap().again);
    }

    #[test]
    fn a_page_left_asks_no_more() {
        let mut logins = Logins::default();
        let heard = asks(&mut logins, 1, 7, ROUTER);
        assert!(logins.moved(7, Some(ROUTER)).is_empty());
        answer(logins.moved(7, Some("https://news.test")), false);
        assert_eq!(heard.recv(), Ok(false));
        assert!(logins.of(7).is_none());
    }

    #[test]
    fn only_a_way_others_can_read_is_said_to_be_open() {
        assert!(is_open(ROUTER) && is_open("http://printer.local:631"));
        assert!(!is_open("https://news.test") && !is_open("http://localhost:3000"));
        assert!(!is_open("http://127.0.0.1:8080") && !is_open("http://[::1]"));
    }
}
