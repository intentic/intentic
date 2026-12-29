//! TRACKERS UNDER A SITE'S OWN NAME (2026-12-29). A site can give a tracker a name of its own (`metrics.site.com`), which
//! the name servers say is really `site.tracker.net` (a CNAME). The lists know the tracker by its real name only, and by
//! the other its cookies are the site's. So when they let a request go to a name under the page's own site that is not the
//! page's own, the name is looked up, and where it is another site's they are asked again with that one in its place.
//!
//! - Only such a request ever waits, once an hour a name, and `WAITS` at most: past that it goes, and what is found is
//!   there for the next. All who ask for a name wait for the one lookup.
//! - What a list lets through by the name the page used goes, as does all of a site the person let through.
//! - It is looked up as the engine itself would do it, or not at all (cloaked/lookup.rs): nobody hears of a name who would
//!   not have heard of it from the engine.
//! - The sandboxes and Intentic's own pages are left alone.
//! - The system says the last name of a chain only. A tracker that itself is behind somebody else's name is not seen.
//! - Of our own engine alone. WebKit judges requests by itself, and WebView2 does not say whom it asks for a name, nor by
//!   which proxy it goes.

mod lookup;

use super::{Asked, Browser, Instead};
use crate::browser::{address, sandboxes};
use crate::state::AppState;
use crate::windows::hosted;
use adblock::request::Request;
use adblock::url_parser::parse_url;
use adblock::Engine;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, Url};
use tokio::sync::{watch, Semaphore};

/// How long a request is held for a name, from when that was first asked for.
const WAITS: Duration = Duration::from_millis(300);

/// How long what was said of a name holds, and how soon one nobody could say anything of is asked for again.
const LASTS: Duration = Duration::from_secs(3600);
const LASTS_UNKNOWN: Duration = Duration::from_secs(60);

/// How many names are looked up at once. A page that needs more has the rest go.
const AT_ONCE: usize = 16;

/// How many names are kept, of private windows and of the others each.
const KEPT: usize = 1000;

/// Whose a name is.
#[derive(Debug, Clone, PartialEq)]
enum Whose {
    /// The site's it is under.
    Own,
    /// Another site's, by this name.
    Other(String),
    /// Nobody could say.
    Unknown,
}

impl Whose {
    /// Of `host`, which the name servers say is `really`. Pure.
    fn of(host: &str, really: Option<String>) -> Self {
        match really {
            None => Whose::Unknown,
            Some(name) if is_public(&name) && site(&name) != site(host) => Whose::Other(name),
            Some(_) => Whose::Own,
        }
    }

    fn lasts(&self) -> Duration {
        match self {
            Whose::Unknown => LASTS_UNKNOWN,
            _ => LASTS,
        }
    }
}

struct Name {
    asked: Instant,
    /// None until it was said.
    whose: watch::Receiver<Option<Whose>>,
}

/// A name being looked up.
pub struct Coming {
    until: Instant,
    whose: watch::Receiver<Option<Whose>>,
}

impl Coming {
    /// Answers once it is known, or has been waited for long enough.
    pub async fn comes(mut self) {
        let known = self.whose.wait_for(Option::is_some);
        let _ = tokio::time::timeout_at(self.until.into(), known).await;
    }
}

/// The names looked up since the app began, written nowhere.
pub struct Names {
    known: HashMap<String, Name>,
    /// Those of private windows, gone with the last of them.
    private: HashMap<String, Name>,
    at_once: Arc<Semaphore>,
}

impl Default for Names {
    fn default() -> Self {
        Names {
            known: HashMap::new(),
            private: HashMap::new(),
            at_once: Arc::new(Semaphore::new(AT_ONCE)),
        }
    }
}

impl Names {
    fn of(&mut self, private: bool) -> &mut HashMap<String, Name> {
        if private {
            &mut self.private
        } else {
            &mut self.known
        }
    }

    /// Whose `host` is, or what says it soon; none where nobody was asked yet, or too long ago.
    fn known(&mut self, host: &str, private: bool) -> Option<Result<Whose, Coming>> {
        let name = self.of(private).get(host)?;
        let age = name.asked.elapsed();
        let whose = name.whose.borrow().clone();
        match whose {
            None if age < WAITS => Some(Err(Coming {
                until: name.asked + WAITS,
                whose: name.whose.clone(),
            })),
            None if age < LASTS_UNKNOWN => Some(Ok(Whose::Unknown)),
            Some(whose) if age < whose.lasts() => Some(Ok(whose)),
            _ => None,
        }
    }

    /// Whose `host` is, which `look` finds out where that is not known.
    fn whose(
        &mut self,
        host: &str,
        private: bool,
        look: impl FnOnce(&str) -> Option<String> + Send + 'static,
    ) -> Result<Whose, Coming> {
        if let Some(known) = self.known(host, private) {
            return known;
        }
        let Ok(turn) = Arc::clone(&self.at_once).try_acquire_owned() else {
            return Ok(Whose::Unknown);
        };
        let names = self.of(private);
        if names.len() >= KEPT {
            names.retain(|_, name| name.asked.elapsed() < LASTS_UNKNOWN);
        }
        if names.len() >= KEPT {
            names.clear();
        }
        let asked = Instant::now();
        let (say, whose) = watch::channel(None);
        names.insert(
            host.to_string(),
            Name {
                asked,
                whose: whose.clone(),
            },
        );
        let host = host.to_string();
        tauri::async_runtime::spawn_blocking(move || {
            let really = look(&host);
            say.send_replace(Some(Whose::of(&host, really)));
            drop(turn);
        });
        Err(Coming {
            until: asked + WAITS,
            whose,
        })
    }

    /// The last private window closed.
    pub fn private_gone(&mut self) {
        self.private.clear();
    }
}

/// What `asked`, which the lists let go by its own name, is answered here instead, by the name it is really; none where it
/// may go. Or what to wait for until that can be said: asked again then, it is judged by what the person has chosen by then.
pub fn judged(
    app: &AppHandle,
    id: u32,
    page: &str,
    private: bool,
    asked: &Asked,
) -> Result<Option<Instead>, Coming> {
    let Some(host) = to_look_up(page, asked.url).filter(|_| !is_ours(app, asked.url)) else {
        return Ok(None);
    };
    let browser = app.state::<Browser>();
    let Some(engine) = browser.blocker().engine_for(page, private) else {
        return Ok(None);
    };
    let known = browser.blocker().names.known(&host, private);
    let whose = match known {
        Some(Ok(whose)) => whose,
        // What goes whoever it is of waits for nothing.
        _ if is_let(&engine, asked) => return Ok(None),
        _ => {
            let mut blocker = browser.blocker();
            blocker.names.whose(&host, private, lookup::really)?
        }
    };
    let Whose::Other(name) = whose else {
        return Ok(None);
    };
    let instead = instead(&engine, asked, &name).filter(|_| !is_let(&engine, asked));
    if instead.is_some() {
        super::count(app, id, asked);
    }
    Ok(instead)
}

/// What is answered instead of `asked`, whose host is really `name`. Pure.
fn instead(engine: &Engine, asked: &Asked, name: &str) -> Option<Instead> {
    let mut url = Url::parse(asked.url).ok()?;
    url.set_host(Some(name)).ok()?;
    let asked = Asked {
        url: url.as_str(),
        ..*asked
    };
    super::instead(engine, &asked)
}

/// Whether a list says that `asked` is to go, by the name the page used. Pure.
fn is_let(engine: &Engine, asked: &Asked) -> bool {
    Request::new(asked.url, asked.from, asked.kind, asked.method).is_ok_and(|request| {
        let found = engine.check_network_request_subset(&request, false, true);
        found.exception.is_some()
    })
}

/// The host of `url`, where somebody else may be behind it: a name under the site of the page at `page` that is neither that
/// page's own nor the site's. Pure.
fn to_look_up(page: &str, url: &str) -> Option<String> {
    let (page, url) = (parse_url(page)?, parse_url(url)?);
    let host = url.hostname();
    let is_under = url.domain() == page.domain() && host != url.domain();
    let bare = |host: &str| host.strip_prefix("www.").unwrap_or(host).to_string();
    let is_asked = is_under
        && matches!(url.schema(), "http" | "https")
        && bare(host) != bare(page.hostname())
        && is_public(host);
    is_asked.then(|| host.to_string())
}

/// The endings of names that mean something on one computer or network only, or nothing at all (RFC 6761, 6762, 7686, 8375,
/// 9476, and those routers and offices took for themselves).
const NOT_PUBLIC: [&str; 16] = [
    "alt",
    "arpa",
    "corp",
    "example",
    "home",
    "internal",
    "intranet",
    "invalid",
    "lan",
    "local",
    "localdomain",
    "localhost",
    "mail",
    "onion",
    "private",
    "test",
];

/// Whether `host` is a name that means the same everywhere: no single word, no address and none of a network's own. Pure.
fn is_public(host: &str) -> bool {
    let host = host.strip_suffix('.').unwrap_or(host);
    let Some((_, ending)) = host.rsplit_once('.') else {
        return false;
    };
    // No name ends in a number, and every address does, or has a colon.
    let is_name = ending.starts_with(|first: char| first.is_ascii_alphabetic());
    is_name && !host.contains(':') && !NOT_PUBLIC.contains(&ending.to_ascii_lowercase().as_str())
}

/// The site `host` is under, as whoever gives names out has it: `site.co.uk`. Pure.
fn site(host: &str) -> Option<String> {
    let host = host.strip_suffix('.').unwrap_or(host);
    let url = parse_url(&format!("https://{host}/"))?;
    Some(url.domain().to_string())
}

/// Whether `url` is of a sandbox the browser is connected to, or of Intentic's own.
fn is_ours(app: &AppHandle, url: &str) -> bool {
    let own = hosted::app_origin(&app.state::<AppState>());
    let ours = sandboxes::origins(app);
    let ours = ours.iter().map(String::as_str).chain([own.as_str()]);
    is_with(url, ours)
}

/// Whether `url` is of the site of one of `others`. Pure.
fn is_with<'a>(url: &str, mut others: impl Iterator<Item = &'a str>) -> bool {
    let of = |url: &str| site(address::web(url)?.host_str()?);
    let its = of(url);
    others.any(|other| its.is_some() && of(other) == its)
}

#[cfg(test)]
mod tests {
    use super::*;
    use adblock::lists::{FilterSet, ParseOptions};
    use std::sync::atomic::{AtomicU32, Ordering};

    fn engine(list: &str) -> Engine {
        let mut set = FilterSet::new(false);
        set.add_filter_list(list.to_string(), ParseOptions::default());
        Engine::new_with_filter_set(set)
    }

    fn asked<'a>(url: &'a str, kind: &'a str) -> Asked<'a> {
        Asked {
            url,
            from: "https://www.shop.com/",
            kind,
            method: "GET",
        }
    }

    #[test]
    fn only_another_name_under_the_pages_own_site_is_looked_up() {
        let page = "https://www.shop.co.uk/basket";
        let host = |url| to_look_up(page, url);
        assert_eq!(
            host("https://metrics.shop.co.uk/a.js?b").as_deref(),
            Some("metrics.shop.co.uk")
        );
        assert_eq!(
            host("http://a.b.shop.co.uk:8080/").as_deref(),
            Some("a.b.shop.co.uk")
        );
        for other in [
            // The page's own, however it is written, and its site's.
            "https://www.shop.co.uk/a.js",
            "https://shop.co.uk/a.js",
            // Somebody else's, whom the lists know by that name.
            "https://tracker.net/a.js",
            "https://metrics.other.co.uk/a.js",
            "data:text/javascript,1",
        ] {
            assert_eq!(host(other), None, "{other}");
        }
        assert_eq!(
            to_look_up("https://shop.com/", "https://www.shop.com/a.js"),
            None
        );
        // One user's pages are not another's.
        assert_eq!(
            to_look_up("https://one.github.io/", "https://two.github.io/a.js"),
            None
        );
    }

    #[test]
    fn a_name_that_means_nothing_elsewhere_is_never_looked_up() {
        for (page, url) in [
            ("http://localhost:5173/", "http://api.localhost:5173/a"),
            ("http://nas.local/", "http://media.nas.local/a"),
            ("http://home.lan/", "http://tv.home.lan/a"),
            (
                "https://wiki.office.internal/",
                "https://a.office.internal/a",
            ),
            ("http://192.168.1.1/", "http://192.168.1.2/a"),
            ("http://[fd00::1]/", "http://[fd00::2]/a"),
            ("http://router/", "http://printer/a"),
            ("http://something.onion/", "http://a.something.onion/a"),
        ] {
            assert_eq!(to_look_up(page, url), None, "{url}");
        }
        for host in [
            "localhost",
            "printer",
            "10.0.0.1",
            "::1",
            "a.home.arpa",
            "NAS.LOCAL",
        ] {
            assert!(!is_public(host), "{host}");
        }
        for host in ["shop.com", "shop.com.", "a.xn--p1ai", "my_name.shop.com"] {
            assert!(is_public(host), "{host}");
        }
    }

    #[test]
    fn the_sandboxes_and_our_own_pages_are_left_alone() {
        let ours = ["https://box.team.dev:8443", "https://app.intentic.dev/"];
        let is_ours = |url| is_with(url, ours.into_iter());
        assert!(is_ours("https://5173-abc.sbx.intentic.dev/a.js"));
        assert!(is_ours("https://preview.team.dev/a.js"));
        assert!(!is_ours("https://metrics.shop.com/a.js"));
    }

    #[test]
    fn a_name_is_another_sites_only_where_the_name_servers_say_so() {
        let of = |really: Option<&str>| Whose::of("metrics.shop.com", really.map(str::to_string));
        assert_eq!(
            of(Some("shop.d1.tracker.net")),
            Whose::Other("shop.d1.tracker.net".into())
        );
        assert_eq!(of(Some("metrics.shop.com")), Whose::Own);
        assert_eq!(of(Some("edge.shop.com")), Whose::Own);
        // What `/etc/hosts` calls it.
        assert_eq!(of(Some("localhost")), Whose::Own);
        assert_eq!(of(None), Whose::Unknown);
    }

    #[test]
    fn a_tracker_is_stopped_by_the_name_it_hides() {
        let engine = engine("||tracker.net^$third-party\n||tracker.net/pixel$important\n");
        let script = asked("https://metrics.shop.com:444/a.js?b=c", "script");
        assert_eq!(crate::browser::blocker::instead(&engine, &script), None);
        let found = instead(&engine, &script, "shop.d1.tracker.net");
        assert_eq!(found.unwrap().status, 403);
        let frame = asked("https://metrics.shop.com/a.html", "subdocument");
        let found = instead(&engine, &frame, "shop.d1.tracker.net");
        assert_eq!(found.unwrap().status, 200);
        // Who sends a site's own files for it is no tracker.
        assert_eq!(instead(&engine, &script, "d1.cloudfront.net"), None);
    }

    #[test]
    fn what_a_list_lets_through_by_either_name_goes() {
        let engine = engine(
            "||tracker.net^\n@@||metrics.shop.com/ok.js$script\n@@||tracker.net/fine.js$script\n",
        );
        let ok = asked("https://metrics.shop.com/ok.js", "script");
        assert!(is_let(&engine, &ok));
        let fine = asked("https://metrics.shop.com/fine.js", "script");
        assert!(!is_let(&engine, &fine));
        assert_eq!(instead(&engine, &fine, "shop.tracker.net"), None);
        let other = asked("https://metrics.shop.com/other.js", "script");
        assert!(!is_let(&engine, &other));
        assert!(instead(&engine, &other, "shop.tracker.net").is_some());
    }

    /// Whose `host` is once that was said, however long that takes here.
    async fn known(names: &mut Names, host: &str, private: bool) -> Option<Whose> {
        let mut whose = names.of(private)[host].whose.clone();
        whose.wait_for(Option::is_some).await.unwrap();
        names.known(host, private)?.ok()
    }

    #[tokio::test]
    async fn all_who_ask_for_a_name_wait_for_one_lookup() {
        static ASKED: AtomicU32 = AtomicU32::new(0);
        let (say, said) = std::sync::mpsc::channel::<()>();
        let said = Arc::new(std::sync::Mutex::new(said));
        let mut names = Names::default();
        let mut waiting: Vec<Coming> = Vec::new();
        for _ in 0..20 {
            let said = Arc::clone(&said);
            let look = move |_: &str| {
                ASKED.fetch_add(1, Ordering::SeqCst);
                said.lock().ok()?.recv().ok()?;
                Some("a.tracker.net".to_string())
            };
            waiting.extend(names.whose("metrics.shop.com", false, look).err());
        }
        say.send(()).unwrap();
        for name in waiting {
            name.comes().await;
        }
        let whose = known(&mut names, "metrics.shop.com", false).await;
        assert_eq!(whose, Some(Whose::Other("a.tracker.net".into())));
        assert_eq!(ASKED.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn a_name_nobody_says_in_time_is_waited_for_no_longer_and_known_later() {
        let (say, said) = std::sync::mpsc::channel::<()>();
        let mut names = Names::default();
        let began = Instant::now();
        let first = names.whose("slow.shop.com", false, move |_| {
            let _ = said.recv();
            Some("a.tracker.net".to_string())
        });
        // Nobody has said it when this goes on.
        first.err().unwrap().comes().await;
        assert!(began.elapsed() >= WAITS);
        // The next does not wait at all.
        let next = names.whose("slow.shop.com", false, |_| None);
        assert_eq!(next.ok(), Some(Whose::Unknown));
        say.send(()).unwrap();
        let whose = known(&mut names, "slow.shop.com", false).await;
        assert_eq!(whose, Some(Whose::Other("a.tracker.net".into())));
    }

    #[tokio::test]
    async fn a_name_is_asked_for_again_in_an_hour_or_a_minute_where_nobody_knew_it() {
        let mut names = Names::default();
        for (host, really, lasts) in [
            ("known.shop.com", Some("known.shop.com"), LASTS),
            ("unknown.shop.com", None, LASTS_UNKNOWN),
        ] {
            let look = move |_: &str| really.map(str::to_string);
            names.whose(host, false, look).err().unwrap().comes().await;
            assert!(names.whose(host, false, look).is_ok());
            let name = names.known.get_mut(host).unwrap();
            name.asked = Instant::now().checked_sub(lasts).unwrap();
            assert!(names.whose(host, false, look).is_err());
        }
    }

    #[tokio::test]
    async fn a_private_windows_names_are_its_own_and_gone_with_it() {
        let look = |_: &str| Some("a.tracker.net".to_string());
        let mut names = Names::default();
        assert!(names.whose("metrics.shop.com", true, look).is_err());
        assert!(known(&mut names, "metrics.shop.com", true).await.is_some());
        assert!(names.known.is_empty());
        names.private_gone();
        assert!(names.private.is_empty());
    }

    #[test]
    fn a_page_of_a_hundred_names_has_most_of_them_go() {
        let (say, said) = std::sync::mpsc::channel::<()>();
        let said = Arc::new(std::sync::Mutex::new(said));
        let mut names = Names::default();
        let waiting = (0..100)
            .filter(|at| {
                let said = Arc::clone(&said);
                let look = move |_: &str| said.lock().ok()?.recv().ok().map(|()| String::new());
                names
                    .whose(&format!("a{at}.shop.com"), false, look)
                    .is_err()
            })
            .count();
        drop(say);
        assert_eq!(waiting, AT_ONCE);
        assert_eq!(names.known.len(), AT_ONCE);
    }
}
