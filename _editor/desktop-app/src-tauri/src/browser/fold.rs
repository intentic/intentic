//! WHETHER THE BAR IS OUT OF THE WAY OF WHAT IS IN FRONT (2026-12-29). The strip always stays, with the tabs and the clock on
//! it; the bar under it folds into the tab in front, which wears an arrow for it, and comes back at a press there, in its own
//! row (the web's local/browser/fold/useFold.ts). What is here says of which tab it does.
//!
//! BY ITSELF IT FOLDS ONLY WHERE IT HAS NOTHING TO SAY: over a game or an app, which has no address, and over a site the person
//! pinned, which they know. One with something of its own on the bar (bar.rs) keeps it. Any other website keeps it until it
//! is folded there by hand. OPENED BY HAND IT STAYS OPEN, AND FOLDED IT STAYS AWAY, for the site or the app (the owner), and
//! the arrow is there for the other of the two.
//!
//! IT IS BACK BY ITSELF where somebody has to read it: a pinned tab that was sent to another site, a connection that proves
//! nothing, a site known to do harm. Nothing else moves it, no pointer near the edge and no scrolling, for a page that
//! jumps under a hand is worse than either.
//!
//! The app says it, and not the strip's page, for a page that comes to the front is laid by it from its first frame
//! (stage.rs [`Stage::folds`](super::stage::Stage::folds)).

use super::by_site::{self, Sites};
use super::tabs::{Drawn, Program, Tab};
use super::{address, draw, editor, history, pinned_site, programs, tell, Browser};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::path::PathBuf;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, Url};

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
struct Known {
    /// Where it was folded, or opened, by hand, by [`key_of`].
    #[serde(default)]
    said: Sites,
    /// The pinned sites that were seen with something of their own on the bar. A page says it only once it is there, and the
    /// bar would go and come back at each start.
    #[serde(default)]
    has: BTreeSet<String>,
}

/// How the bar over what is in front stands, where it can be away at all.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Stands {
    pub away: bool,
    /// As a press had it, and not by itself.
    pub by_hand: bool,
}

/// A press on the tab in front turns the bar at once, and two of them pin that tab or let it go: one this short before that was
/// the first of the two. As long as a system waits for the second, and the time it takes to hear of both.
const TWICE: Duration = Duration::from_secs(1);

/// What was said of a site or an app before the last press.
#[derive(Debug)]
struct Before {
    key: String,
    private: bool,
    was: Option<bool>,
    at: Instant,
}

#[derive(Debug, Default)]
pub struct Folds {
    file: PathBuf,
    known: Known,
    before: Option<Before>,
}

impl Folds {
    pub fn load(file: PathBuf) -> Self {
        let known = super::history::read(&file).unwrap_or_default();
        Folds {
            file,
            known,
            before: None,
        }
    }

    fn keep(&self) {
        let kept = serde_json::to_vec(&self.known)
            .map_err(std::io::Error::other)
            .and_then(|bytes| history::save(&self.file, &bytes));
        if let Err(error) = kept {
            eprintln!("intentic: where the bar is folded could not be saved: {error}");
        }
    }

    /// `tab`, a pinned one, has something of its own on the bar: whether that is news.
    pub(super) fn sees(&mut self, tab: &Tab) -> bool {
        let is_its = tab.pinned && tab.is_site() && !tab.bar.is_empty();
        let Some(key) = is_its.then(|| key_of(tab)).flatten() else {
            return false;
        };
        let is_news = self.known.has.insert(key);
        if is_news {
            self.keep();
        }
        is_news
    }

    /// Whether the bar over `tab` is away where nothing was said of it; `more` is whether its app is opened with something
    /// else too. Pure.
    fn usually(&self, tab: &Tab, more: bool) -> bool {
        if more || !tab.bar.is_empty() {
            return false;
        }
        if tab.is_site() {
            // Without what it was pinned on, nothing would say that it was sent to another site.
            let is_known = tab.pinned_on().is_some();
            return is_known && key_of(tab).is_some_and(|key| !self.known.has.contains(&key));
        }
        tab.program.is_some() || editor::is_app(&tab.url)
    }

    /// How the bar over `tab` stands; none where it cannot be away. Pure.
    fn of(&self, tab: &Tab, more: bool, private: bool) -> Option<Stands> {
        if !may(tab) {
            return None;
        }
        let said = self.known.said.of(&key_of(tab)?, private);
        Some(Stands {
            away: said.unwrap_or_else(|| self.usually(tab, more)),
            by_hand: said.is_some(),
        })
    }

    /// Whether what was said by hand of `key` is news to save. It is kept where the bar would be so anyway too, for the
    /// arrow it is had back by.
    fn says(&mut self, key: &str, folded: bool, private: bool) -> bool {
        self.before = Some(Before {
            key: key.to_string(),
            private,
            was: self.known.said.own(key, private),
            at: Instant::now(),
        });
        self.known.said.tell(key, folded, !folded, private)
    }

    /// `tab` was pinned, or let go, at `now`: the press just before, if it turned the bar over it, was the first of two and is
    /// unsaid. Whether there was one.
    pub(super) fn unsays(&mut self, tab: &Tab, private: bool, now: Instant) -> bool {
        let is_its = |before: &Before| {
            before.private == private
                && now.saturating_duration_since(before.at) < TWICE
                && key_of(tab).is_some_and(|key| key == before.key)
        };
        let Some(before) = self.before.take().filter(is_its) else {
            return false;
        };
        self.known.said.put_back(&before.key, before.was, private);
        if !private {
            self.keep();
        }
        true
    }

    /// How it stands over the tabs in front, of which it is about `active`: away only where each of them has it so, for it would
    /// go and come as one or the other is worked in. None where a press on "fold" would do nothing. Pure.
    fn of_front(&self, front: &[Tab], active: u32, more: &[u32], private: bool) -> Option<Stands> {
        let of = |tab: &Tab| self.of(tab, more.contains(&tab.id), private);
        let own = of(front.iter().find(|tab| tab.id == active)?)?;
        let mut others = front.iter().filter(|tab| tab.id != active);
        others
            .all(|tab| of(tab).is_some_and(|stands| stands.away))
            .then_some(own)
    }

    /// The last private window closed.
    pub(super) fn private_gone(&mut self) {
        self.known.said.private_gone();
    }
}

/// What the bar is folded for in `tab`: its site, or the app that is in it, whether by its window or by the page before that
/// is there. None for what has no name to keep it by: a file, a new tab. Pure.
fn key_of(tab: &Tab) -> Option<String> {
    let of_sandbox = |kind: &str, name: &str| {
        let sandbox = tab.sandbox.as_deref().unwrap_or_default();
        format!("{kind}:{sandbox}/{name}")
    };
    match (tab.program, tab.drawn) {
        (Some(Program::App), _) => {
            let name = programs::own_name(tab.app.as_deref().unwrap_or_default());
            Some(of_sandbox("app", &name))
        }
        (Some(Program::Own), _) => Some("own:".to_string()),
        (Some(Program::Folder), _) => Some("folder:".to_string()),
        (None, Some(_)) if editor::is_app(&tab.url) => {
            let app = editor::app_at(&tab.url).unwrap_or_default();
            Some(of_sandbox("app", &programs::own_name(&app)))
        }
        (None, Some(_)) => match editor::place_at(&tab.url) {
            // Whichever folder or conversation it is on.
            Some(place) => Some(of_sandbox(place, "")),
            None => {
                let url = Url::parse(&tab.url).ok()?;
                Some(of_sandbox("page", url.path()))
            }
        },
        (None, None) => by_site::site_of(&tab.url),
    }
}

/// Whether nobody on the way could have read or changed the page at `url`, as far as its address says. Pure.
fn is_safe(url: &Url) -> bool {
    let is_here = match url.host() {
        Some(url::Host::Domain(name)) => name == "localhost" || name.ends_with(".localhost"),
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
        None => false,
    };
    url.scheme() == "https" || is_here
}

/// Whether the bar over `tab` can be away at all: not where it says what the person has to know, nor over a sandbox, whose own
/// controls and search are on it and nowhere else. Pure.
fn may(tab: &Tab) -> bool {
    if tab.is_new() || tab.crashed || tab.trouble.is_some() || tab.dangerous || tab.unproven {
        return false;
    }
    match (tab.program, tab.drawn) {
        (Some(_), _) | (None, Some(Drawn::App)) => true,
        (None, Some(Drawn::Editor)) => false,
        (None, None) => {
            address::web(&tab.url).is_some_and(|url| is_safe(&url))
                && tab
                    .pinned_on()
                    .is_none_or(|on| pinned_site::is_one(on, &tab.url))
        }
    }
}

/// How the bar in window `label` stands; none where it cannot be away, and there is nothing to offer.
pub(super) fn of(app: &AppHandle, label: &str) -> Option<Stands> {
    let browser = app.state::<Browser>();
    let (front, active, private) = {
        let hosts = browser.hosts();
        let host = hosts.get(label)?;
        let ids = host.front().into_iter();
        let front: Vec<Tab> = ids.filter_map(|id| host.tabs.get(id).cloned()).collect();
        (front, host.tab()?, host.private.is_some())
    };
    let more = programs::with_more(app, &front);
    let folds = browser.folds();
    folds.of_front(&front, active, &more, private)
}

/// Folds the bar for what is in tab `id`, or has it there, from now on and in every window.
pub(super) fn turn(app: &AppHandle, id: u32, folded: bool) {
    let browser = app.state::<Browser>();
    let tab = browser.with_host_of(id, |_, host| {
        Some((host.tabs.get(id)?.clone(), host.private.is_some()))
    });
    let Some((tab, private)) = tab.flatten() else {
        return;
    };
    let Some(key) = key_of(&tab).filter(|_| may(&tab)) else {
        return;
    };
    {
        let mut folds = browser.folds();
        if folds.says(&key, folded, private) {
            folds.keep();
        }
    }
    let labels: Vec<String> = browser.hosts().keys().cloned().collect();
    for label in labels {
        // The page goes over the bar before the strip has let go of it. The other way round it is the strip that comes first:
        // what it draws would else be missing where the page was.
        if folded {
            draw(app, &label);
        }
        tell(app, &label);
    }
}

/// Every window draws what is in front of it, and has it told, for the bar over it may stand otherwise now.
pub(super) fn tell_all(app: &AppHandle) {
    let labels: Vec<String> = app.state::<Browser>().hosts().keys().cloned().collect();
    for label in labels {
        draw(app, &label);
        tell(app, &label);
    }
}

#[cfg(test)]
mod tests {
    use super::super::bar;
    use super::*;

    fn pinned(id: u32, home: &str) -> Tab {
        Tab {
            pinned: true,
            home: Some(home.into()),
            ..Tab::new(id, home)
        }
    }

    fn shortcut() -> Vec<bar::Item> {
        vec![bar::Item {
            id: "shortcut-0".into(),
            label: "New post".into(),
            ..bar::Item::default()
        }]
    }

    fn window(id: u32, app: &str) -> Tab {
        Tab {
            sandbox: Some("box-a".into()),
            app: Some(app.into()),
            ..Tab::standing(id, Program::App, 7, "GIMP")
        }
    }

    fn page(id: u32, path: &str, drawn: Drawn) -> Tab {
        let url = format!("https://app.test/s/box-a{path}");
        Tab::drawn(id, &url, drawn, Some("box-a".into()))
    }

    /// Says of `tab` what a press says.
    fn say(folds: &mut Folds, tab: &Tab, folded: bool) {
        folds.says(&key_of(tab).unwrap(), folded, false);
    }

    /// Whether the bar over `tab` is away, whoever had it so.
    fn is_away(folds: &Folds, tab: &Tab) -> Option<bool> {
        folds.of(tab, false, false).map(|stands| stands.away)
    }

    #[test]
    fn it_folds_by_itself_over_a_pinned_site_and_an_app() {
        let folds = Folds::default();
        let of = |tab: &Tab| is_away(&folds, tab);
        assert_eq!(of(&pinned(1, "https://mail.test/inbox")), Some(true));
        assert_eq!(of(&window(1, "org.gimp.GIMP")), Some(true));
        assert_eq!(of(&page(1, "/floating/app?app=a", Drawn::App)), Some(true));
        assert_eq!(of(&page(1, "/floating/app", Drawn::App)), Some(true));
        // It can be folded over these, by hand.
        assert_eq!(of(&Tab::new(1, "https://news.test/")), Some(false));
        assert_eq!(of(&page(1, "/files", Drawn::App)), Some(false));
        // And never over these.
        for tab in [
            Tab::new(1, ""),
            Tab::new(1, "file:///home/ada/a.pdf"),
            page(1, "/", Drawn::Editor),
        ] {
            assert_eq!(of(&tab), None, "{}", tab.url);
        }
    }

    #[test]
    fn a_sandboxes_files_keep_it_until_it_is_folded_there_in_whichever_folder() {
        let mut folds = Folds::default();
        let files = |folder: &str| page(1, &format!("/floating/files{folder}"), Drawn::App);
        assert_eq!(is_away(&folds, &files("/notes")), Some(false));
        say(&mut folds, &files("/notes"), true);
        assert_eq!(is_away(&folds, &files("/Invoices/2026")), Some(true));
        assert_eq!(is_away(&folds, &files("")), Some(true));
    }

    #[test]
    fn what_has_something_on_the_bar_keeps_it() {
        let mut folds = Folds::default();
        assert_eq!(
            folds
                .of(&window(1, "org.gimp.GIMP"), true, false)
                .map(|stands| stands.away),
            Some(false)
        );
        let mut mail = pinned(1, "https://mail.test/");
        mail.bar = shortcut();
        assert_eq!(is_away(&folds, &mail), Some(false));
        assert!(folds.known.has.insert(key_of(&mail).unwrap()));
        // Its page has not said it yet, the next time.
        assert_eq!(
            is_away(&folds, &pinned(2, "https://mail.test/")),
            Some(false)
        );
        say(&mut folds, &mail, true);
        assert_eq!(is_away(&folds, &mail), Some(true));
    }

    #[test]
    fn it_is_back_where_the_person_has_to_read_it() {
        let folds = Folds::default();
        let mail = pinned(1, "https://mail.test/inbox");
        let at = |url: &str| Tab {
            url: url.into(),
            ..mail.clone()
        };
        let of = |tab: &Tab| is_away(&folds, tab);
        assert_eq!(of(&at("https://calendar.mail.test/")), Some(true));
        assert_eq!(of(&at("https://id.test/sign-in")), None);
        assert_eq!(of(&at("http://mail.test/inbox")), None);
        for tab in [
            Tab {
                dangerous: true,
                ..mail.clone()
            },
            Tab {
                unproven: true,
                ..mail.clone()
            },
            Tab {
                crashed: true,
                ..mail.clone()
            },
        ] {
            assert_eq!(of(&tab), None);
        }
        // Nobody is on the way to what runs here.
        assert_eq!(of(&pinned(1, "http://localhost:5173/")), Some(true));
        assert_eq!(of(&pinned(1, "http://127.0.0.1:8080/")), Some(true));
        assert_eq!(of(&pinned(1, "http://192.168.1.20/")), None);
    }

    #[test]
    fn one_pinned_before_its_address_was_kept_folds_on_the_site_it_came_back_on() {
        let folds = Folds::default();
        let at = |url: &str| Tab {
            home: None,
            stood: Some("https://mail.test/thread/7".into()),
            ..pinned(1, url)
        };
        let of = |tab: &Tab| is_away(&folds, tab);
        assert_eq!(of(&at("https://mail.test/inbox")), Some(true));
        assert_eq!(of(&at("https://id.test/sign-in")), None);
        let unknown = Tab {
            stood: None,
            ..at("https://mail.test/inbox")
        };
        assert_eq!(of(&unknown), Some(false));
    }

    #[test]
    fn what_was_said_by_hand_is_kept_for_the_site_and_the_app() {
        let mut folds = Folds::default();
        let news = Tab::new(1, "https://www.news.test/today");
        say(&mut folds, &news, true);
        assert_eq!(
            is_away(&folds, &Tab::new(2, "https://news.test/")),
            Some(true)
        );
        assert_eq!(
            is_away(&folds, &Tab::new(2, "https://other.test/")),
            Some(false)
        );
        let gimp = page(1, "/floating/app?app=debian%3Agimp", Drawn::App);
        say(&mut folds, &gimp, false);
        // The window that takes the place of its page is the same app.
        assert_eq!(is_away(&folds, &window(2, "org.gimp.GIMP")), Some(false));
        assert_eq!(
            is_away(&folds, &window(2, "org.inkscape.Inkscape")),
            Some(true)
        );
    }

    #[test]
    fn the_arrow_is_there_for_what_was_said_by_hand_and_no_more() {
        let mut folds = Folds::default();
        let stands = |away, by_hand| Some(Stands { away, by_hand });
        let news = Tab::new(1, "https://news.test/");
        assert_eq!(folds.of(&news, false, false), stands(false, false));
        say(&mut folds, &news, true);
        assert_eq!(folds.of(&news, false, false), stands(true, true));
        // As it would be by itself, and it was folded here before.
        say(&mut folds, &news, false);
        assert_eq!(folds.of(&news, false, false), stands(false, true));
        let mail = pinned(2, "https://mail.test/");
        assert_eq!(folds.of(&mail, false, false), stands(true, false));
        say(&mut folds, &mail, false);
        assert_eq!(folds.of(&mail, false, false), stands(false, true));
    }

    #[test]
    fn the_first_of_two_presses_that_pin_a_tab_says_nothing_of_the_bar() {
        let mut folds = Folds::default();
        let stands = |away, by_hand| Some(Stands { away, by_hand });
        let mail = pinned(1, "https://mail.test/");
        say(&mut folds, &mail, false);
        assert!(folds.unsays(&mail, false, Instant::now()));
        assert_eq!(folds.of(&mail, false, false), stands(true, false));
        // What was said before it stays said.
        say(&mut folds, &mail, false);
        say(&mut folds, &mail, true);
        assert!(folds.unsays(&mail, false, Instant::now()));
        assert_eq!(folds.of(&mail, false, false), stands(false, true));
        // A press some time before, one on another tab, and the one that is unsaid already are none of it.
        say(&mut folds, &mail, true);
        assert!(!folds.unsays(&mail, false, Instant::now() + TWICE));
        say(&mut folds, &mail, true);
        assert!(!folds.unsays(&pinned(2, "https://news.test/"), false, Instant::now()));
        assert!(!folds.unsays(&mail, false, Instant::now()));
        assert_eq!(folds.of(&mail, false, false), stands(true, true));
    }

    #[test]
    fn side_by_side_it_is_away_only_over_all_of_them() {
        let mut folds = Folds::default();
        let mail = pinned(1, "https://mail.test/");
        let news = Tab::new(2, "https://news.test/");
        let new = Tab::new(3, "");
        let of = |folds: &Folds, front: &[Tab], active: u32| {
            let stands = folds.of_front(front, active, &[], false);
            stands.map(|stands| stands.away)
        };
        let both = [mail.clone(), news.clone()];
        assert_eq!(of(&folds, &both, 1), None);
        // Folded there, it is away for both.
        assert_eq!(of(&folds, &both, 2), Some(false));
        assert_eq!(of(&folds, &[mail, new], 1), None);
        say(&mut folds, &news, true);
        assert_eq!(of(&folds, &both, 1), Some(true));
        assert_eq!(of(&folds, &both, 2), Some(true));
    }
}
