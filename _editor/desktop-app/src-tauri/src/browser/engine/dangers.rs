//! SITES KNOWN TO BE DANGEROUS (2026-12-27): ones that pass for another to take a password or money, or hand out a program
//! that does harm. Where a tab, or a window a page opened, goes to one, the app's own warning comes in the site's place
//! (sheets.rs `warning`), before anything was asked of it.
//!
//! Chrome asks Google about each address, by a key of Google's. Here lists that are published to everyone are fetched as a
//! blocker's are (blocker/lists.rs) and read on this computer, so no address leaves it. They know fewer than Google does,
//! and a site they are wrong about is one press further away.
//!
//! The way on from a warning is an address under the site's own, with a word in it nobody was told but that warning. Its
//! document is of no site (`HEADS`), so no other page, the site's least of all, can read the word or press for the person.
//! It holds until the app ends.

use super::super::blocker::{self, lists};
use super::super::Browser;
use super::{page, sheets};
use crate::state::AppState;
use lists::{For, List, Shelf, Wanted};
use std::collections::hash_map::DefaultHasher;
use std::collections::{HashSet, VecDeque};
use std::hash::{Hash, Hasher};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;
use tauri::{AppHandle, Manager, Url};
use tokio::sync::watch;
use url::Position;

/// Each is named to the person as who says so. None of them warned of any of the 10,000 sites people go to most, when they
/// were chosen; the larger ones made for keeping whole networks from what is merely suspicious did, of eighteen.
const LISTS: &[List] = &[
    lists::of(
        "uBlock Origin",
        "https://ublockorigin.github.io/uAssets/filters/badware.min.txt",
        For::Everyone,
    ),
    lists::of(
        "OpenPhish and PhishTank",
        "https://malware-filter.gitlab.io/malware-filter/phishing-filter.txt",
        For::Everyone,
    ),
    // Its sites alone, without the single files on sites others share: those are a hundred times as much to fetch.
    lists::of(
        "URLhaus",
        "https://malware-filter.gitlab.io/malware-filter/urlhaus-filter-dnscrypt-blocked-names-online.txt",
        For::Everyone,
    ),
    // What the country's own response team warns of, most of it in no other list.
    lists::of(
        "CERT Polska",
        "https://hole.cert.pl/domains/v2/domains_adblock.txt",
        For::Speakers(&["pl", "szl"]),
    ),
];

/// How often what is due is looked for, and how soon again where no list has come yet.
const LOOK: Duration = Duration::from_secs(3600);
const LOOK_AGAIN: Duration = Duration::from_secs(180);

/// How long the first pages wait for what is kept of them to be read. Longer than it takes on a slow computer: the page a
/// browser is started with may be a link out of a letter, which is where most of these are met.
const READ_WITHIN: Duration = Duration::from_secs(5);

/// How many warnings can be gone on from at once, the newest of them.
const GIVEN: usize = 64;

/// Where a warning's ways lead, under the site's address: the word, and `leave` after it or nothing.
const WAY: &str = "/.intentic/";

/// What a warning is answered with. `sandbox`: it is of no site.
const HEADS: [(&str, &str); 3] = [
    ("Cache-Control", "no-store"),
    ("Content-Security-Policy", "sandbox allow-scripts"),
    ("Cross-Origin-Opener-Policy", "same-origin"),
];

pub fn heads() -> Vec<(String, String)> {
    HEADS
        .map(|(name, value)| (name.to_string(), value.to_string()))
        .into()
}

/// A warning that may be gone on from.
struct Given {
    word: String,
    site: String,
    url: String,
    private: bool,
}

#[derive(Default)]
struct Passes {
    given: VecDeque<Given>,
    /// The sites the person went on to, in a private window or another.
    open: HashSet<(String, bool)>,
}

#[derive(Default)]
pub struct Dangers {
    /// None until what is kept was read.
    named: watch::Sender<Option<Arc<Named>>>,
    passes: Mutex<Passes>,
}

impl Dangers {
    fn passes(&self) -> MutexGuard<'_, Passes> {
        self.passes.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The last private window closed.
    pub fn private_gone(&self) {
        let mut passes = self.passes();
        passes.open.retain(|(_, private)| !private);
        passes.given.retain(|given| !given.private);
    }
}

/* WHAT THE LISTS SAY. */

/// The sites and the places on them each list names, by their marks alone, in order: hundreds of thousands in a megabyte or
/// two.
#[derive(Default)]
struct Named(Vec<(&'static str, Vec<u64>)>);

/// A site with all that is under it, or a place on it with all that is under that. Pure.
fn mark(host: &str, place: &str) -> u64 {
    let mut mark = DefaultHasher::new();
    (host, place).hash(&mut mark);
    mark.finish()
}

/// What one line of a list names, and whether it takes it back; none where it says anything a site and a place do not. Pure.
fn named_in(line: &str) -> Option<(u64, bool)> {
    let line = line.trim();
    let (line, is_back) = match line.strip_prefix("@@") {
        Some(line) => (line, true),
        None => (line, false),
    };
    let (what, of_pages) = match line.rsplit_once('$') {
        Some((what, options)) => {
            let is_plain = |one: &str| matches!(one, "doc" | "document" | "all" | "important");
            if !options.split(',').all(is_plain) {
                return None;
            }
            (what, options != "important")
        }
        None => (line, false),
    };
    let (what, is_rule) = match what.strip_prefix("||") {
        Some(what) => (what, true),
        None => (what, false),
    };
    // Without the bars it is a bare name, one to a line, or a piece of some address.
    if !is_rule && what.len() != line.len() {
        return None;
    }
    let what = what.trim_end_matches(['^', '|']).to_ascii_lowercase();
    let (host, place) = what.split_at(what.find('/').unwrap_or(what.len()));
    let is_host = host.contains('.')
        && !host.starts_with(['.', '-'])
        && host
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'_'));
    // A place is named for what is fetched from it as well as for what is gone to, and only the latter is meant here.
    let is_place = place.is_empty() || (is_rule && of_pages && !place.contains(['*', '^']));
    (is_host && is_place).then(|| (mark(host.trim_end_matches('.'), place), is_back))
}

fn marks(text: &str) -> Vec<u64> {
    let (back, mut marks): (Vec<_>, Vec<_>) = text
        .lines()
        .filter_map(named_in)
        .partition(|(_, is_back)| *is_back);
    if !back.is_empty() {
        let back: HashSet<u64> = back.into_iter().map(|(mark, _)| mark).collect();
        marks.retain(|(mark, _)| !back.contains(mark));
    }
    let mut marks: Vec<u64> = marks.into_iter().map(|(mark, _)| mark).collect();
    marks.sort_unstable();
    marks.dedup();
    marks.shrink_to_fit();
    marks
}

/// How many parts of one address are looked for: a site writes it as long as it likes.
const PARTS: usize = 128;

/// `place` and each start of it that ends where a part of it does. Pure.
fn starts(place: &str) -> impl Iterator<Item = &str> {
    let is_within = |of: char| of.is_ascii_alphanumeric() || matches!(of, '_' | '-' | '.' | '%');
    place
        .char_indices()
        .filter(move |(_, of)| !is_within(*of))
        .flat_map(|(at, of)| [&place[..at], &place[..at + of.len_utf8()]])
        .take(PARTS)
        .chain([place])
}

impl Named {
    /// Who warns of `url`. Pure.
    fn by(&self, url: &Url) -> Option<&'static str> {
        let host = url.host_str()?.trim_end_matches('.').to_ascii_lowercase();
        let place = url[Position::BeforePath..Position::AfterQuery].to_ascii_lowercase();
        let mut hosts = Vec::new();
        let mut rest = host.as_str();
        while rest.contains('.') {
            hosts.push(rest);
            rest = rest.split_once('.').map_or("", |(_, rest)| rest);
        }
        let marks: Vec<u64> = hosts
            .iter()
            .flat_map(|host| starts(&place).map(|start| mark(host, start)))
            .collect();
        let is_in = |named: &[u64]| marks.iter().any(|mark| named.binary_search(mark).is_ok());
        self.0
            .iter()
            .find(|(_, named)| is_in(named))
            .map(|(who, _)| *who)
    }
}

/* READ, AND ASKED FOR AGAIN. */

/// Reads what is kept of the lists in `folder`, asks for what is due, and goes on doing so.
pub fn start(app: &AppHandle, folder: PathBuf) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut shelf = Shelf::open(folder);
        let mut read_for = None;
        // allow(product-polling): who publishes a list tells nobody that there is a new one; each is asked for when it is due
        loop {
            let wanted = Wanted {
                notices: false,
                languages: blocker::spoken(&app),
            };
            if read_for.as_ref() != Some(&wanted) {
                shelf = read(&app, shelf, wanted.clone()).await;
                read_for = Some(wanted.clone());
            }
            if shelf.refresh_of(wanted.of(LISTS)).await {
                shelf = read(&app, shelf, wanted).await;
            }
            let has_any = {
                let browser = app.state::<Browser>();
                let named = browser.engine.dangers.named.borrow();
                named.as_ref().is_some_and(|named| !named.0.is_empty())
            };
            tokio::time::sleep(if has_any { LOOK } else { LOOK_AGAIN }).await;
        }
    });
}

async fn read(app: &AppHandle, shelf: Shelf, wanted: Wanted) -> Shelf {
    let to = app.clone();
    let folder = shelf.folder().to_path_buf();
    let read = tauri::async_runtime::spawn_blocking(move || {
        let named = wanted
            .of(LISTS)
            .filter_map(|list| Some((list.name, marks(&shelf.text(list)?))))
            .collect();
        let browser = to.state::<Browser>();
        let dangers = &browser.engine.dangers;
        dangers.named.send_replace(Some(Arc::new(Named(named))));
        shelf
    });
    read.await.unwrap_or_else(|error| {
        eprintln!("browser: the lists of dangerous sites could not be read: {error}");
        // Or each page would wait for them.
        let browser = app.state::<Browser>();
        let dangers = &browser.engine.dangers;
        dangers.named.send_replace(Some(Arc::default()));
        Shelf::open(folder)
    })
}

/* A PAGE THAT IS GONE TO. */

/// Whether `url` is warned of, gone on to or not.
pub fn is_known(app: &AppHandle, url: &str) -> bool {
    let browser = app.state::<Browser>();
    let named = browser.engine.dangers.named.borrow().clone();
    let url = Url::parse(url).ok();
    named
        .zip(url)
        .is_some_and(|(named, url)| named.by(&url).is_some())
}

/// What the document `url`, gone to in tab `id` or in a window its page opened (`popup`), is answered instead of by its
/// site; none where it may come.
pub async fn instead(
    app: &AppHandle,
    id: u32,
    url: &str,
    private: bool,
    popup: bool,
) -> Option<String> {
    let url = Url::parse(url).ok()?;
    let site = url.host_str()?.to_string();
    let browser = app.state::<Browser>();
    let dangers = &browser.engine.dangers;
    if let Some(way) = url.path().strip_prefix(WAY) {
        let (word, leaves) = match way.strip_suffix("/leave") {
            Some(word) => (word, true),
            None => (way, false),
        };
        let given = {
            let mut passes = dangers.passes();
            let at = passes
                .given
                .iter()
                .position(|given| given.word == word && given.site == site);
            at.and_then(|at| passes.given.remove(at))
        };
        if let Some(given) = given {
            if leaves {
                page::leave(app, id);
                return Some(String::new());
            }
            dangers.passes().open.insert((site, given.private));
            return Some(sheets::on_to(&given.url));
        }
    }
    let mut named = dangers.named.subscribe();
    let named = tokio::time::timeout(READ_WITHIN, named.wait_for(Option::is_some));
    let named = named.await.ok()?.ok()?.clone()?;
    let who = named.by(&url)?;
    let word = uuid::Uuid::new_v4().simple().to_string();
    let way = format!("{WAY}{word}");
    {
        let mut passes = dangers.passes();
        if passes.open.contains(&(site.clone(), private)) {
            return None;
        }
        passes.given.push_back(Given {
            word,
            site: site.clone(),
            url: url.to_string(),
            private,
        });
        if passes.given.len() > GIVEN {
            passes.given.pop_front();
        }
    }
    let worn = app.state::<AppState>().worn();
    Some(sheets::warning(&site, who, &way, popup, worn))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn named(text: &str) -> Named {
        Named(vec![("a list", marks(text))])
    }

    fn warns(named: &Named, url: &str) -> bool {
        named.by(&Url::parse(url).unwrap()).is_some()
    }

    #[test]
    fn a_site_is_named_with_all_under_it_and_no_other() {
        let named = named(
            "! Title: x\n[Adblock Plus]\n||bad.test^\n||worse.test^$all\n||shop.sold.test^$doc\nplain.test\n192.0.2.7\n",
        );
        for url in [
            "https://bad.test/",
            "http://WWW.Bad.test/a?b",
            "https://bad.test./",
            "https://worse.test/x",
            "https://a.shop.sold.test/",
            "https://plain.test/",
            "http://192.0.2.7/setup.exe",
        ] {
            assert!(warns(&named, url), "{url}");
        }
        for url in [
            "https://notbad.test/",
            "https://bad.test.example/",
            "https://sold.test/",
            "https://other.test/?bad.test",
            "http://1.192.0.2/",
        ] {
            assert!(!warns(&named, url), "{url}");
        }
    }

    #[test]
    fn a_place_on_a_site_others_share_is_named_alone() {
        let named = named(
            "||pages.test/view/fake|$doc\n||pages.test/d/Ab1^$all\n||pages.test/s/?id=9^$all\n||pages.test/dir/$doc\n",
        );
        for url in [
            "https://pages.test/view/fake",
            "https://pages.test/view/fake/more",
            "https://pages.test/d/ab1?edit",
            "https://pages.test/s/?id=9&x=1",
            "https://pages.test/dir/any",
        ] {
            assert!(warns(&named, url), "{url}");
        }
        for url in [
            "https://pages.test/",
            "https://pages.test/view/faker",
            "https://pages.test/d/ab12",
            "https://pages.test/s/?id=99",
        ] {
            assert!(!warns(&named, url), "{url}");
        }
    }

    #[test]
    fn what_says_more_than_a_place_names_none() {
        let named = named(
            "||a.test^$doc,to=com\n||b.test/script.js\n||c.test/*/x$doc\n/^https:\\/\\/d\\.test/$doc\n-e.test^$doc\n||test^\nf.test##.ad\n||g.test^\n@@||g.test^$doc\n||h.test^$script\n",
        );
        assert_eq!(named.0[0].1, Vec::<u64>::new());
    }

    #[test]
    fn an_address_of_any_length_is_looked_at() {
        let long = format!("https://good.test/{}", "a/".repeat(100_000));
        assert!(!warns(&named("||bad.test^\n"), &long));
        assert!(warns(&named("||good.test^\n"), &long));
    }

    #[test]
    fn each_list_is_fetched_privately_and_the_country_s_own_where_its_language_is_read() {
        let of = |language: &str| {
            let wanted = Wanted {
                notices: false,
                languages: vec![language.into()],
            };
            wanted.of(LISTS).count()
        };
        assert_eq!((of("en-US"), of("pl-PL")), (3, 4));
    }
}
