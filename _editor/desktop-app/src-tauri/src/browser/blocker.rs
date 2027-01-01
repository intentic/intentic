//! ADVERTS AND TRACKERS, KEPT OUT (2026-12-23), by the filter lists every blocker shares
//! (blocker/lists.rs), read by Brave's engine. On from the first page, private windows included, and off for a site that
//! needs them. What a list says is done in four places:
//!
//! - ASKED FOR: each request is judged before it leaves (`judged`). One that is an advert's is answered here instead, with
//!   nothing, or with what the list says keeps the site going (`redirect=`). On Linux WebKit judges them itself, by the
//!   same lists handed to it as its own rules, and says nothing of what it stopped, so nothing is counted there. Our own
//!   engine's are judged once more by the name a tracker hides behind (blocker/cloaked.rs).
//! - SHOWN: the page's own script (looks.rs) asks what to hide at its address, then about the classes and ids it meets.
//! - RUN: a list may switch a site's advert code off with a small function (`+js(…)`), which must be there before the
//!   site's first script (`before`). They are `@intentic/page-looks`'s own; one a list would have to be trusted for has no
//!   name here, so nothing a list says is ever run.
//! - OPENED: a window that is an advert is not (`is_advert`).
//!
//! STRICTER PRIVACY (2026-12-25), where it is blocked and as long as that is chosen: other sites' cookies are kept out
//! (blocker/third_party.rs; on Linux by the engine itself), a site is told that its reader is not to be sold (`Sec-GPC`; by
//! WebKit itself, blocker/signal.rs), and is not told which computer this is (blocker/disguise.rs).
//! Any of the three may break a sign-in, which letting the site through mends.
//!
//! COOKIES REFUSED (2026-12-27): a site that asks is told no by the page's own script (blocker/consent.rs), on from the first
//! page as the rest is. The lists that know such notices only hide them until that is done: were the notice kept from
//! coming, the site would never be told.
//!
//! The page itself is always let through: a list stops what a page brings along, never the page a person asked for. Whether
//! that one is dangerous is not a blocker's to say (engine/dangers.rs).

use super::by_site::{site_of, Sites};
use super::view::{self, View};
use super::{history, looks, pages, Browser};
use adblock::request::Request;
use adblock::resources::Resource;
use adblock::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, Webview};
use tokio::sync::watch;

#[cfg(target_os = "linux")]
pub mod cloaked;
pub mod consent;
pub mod disguise;
pub mod languages;
pub(super) mod lists;
#[cfg(windows)]
mod third_party;

/// The lists, read.
pub struct Judge {
    engine: Engine,
    /// What they hide on a site they say nothing of, and that no class or id asks for: some hundreds of selectors. A page is
    /// told them apart from its own, by which it knows what was an advert there.
    anywhere: HashSet<String>,
    /// The lists of notices about cookies, which only hide.
    notices: Option<Engine>,
}

impl From<Engine> for Judge {
    fn from(engine: Engine) -> Self {
        // A name nobody can have (RFC 2606).
        let anywhere = engine
            .url_cosmetic_resources("https://nobody.invalid/")
            .hide_selectors;
        Judge {
            engine,
            anywhere,
            notices: None,
        }
    }
}

impl std::ops::Deref for Judge {
    type Target = Engine;

    fn deref(&self) -> &Engine {
        &self.engine
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Chosen {
    on: bool,
    /// Whether a site that asks about cookies is told no, and its notice hidden. Under a name of its own: `notices`, which
    /// only hid them, was off for everyone who had not turned it on, and is in the file of whoever chose anything else.
    #[serde(rename = "refuses")]
    notices: bool,
    /// Whether sites are kept from knowing their reader again, too.
    strict: bool,
    sites: Sites,
}

impl Default for Chosen {
    fn default() -> Self {
        Chosen {
            on: true,
            notices: true,
            strict: true,
            sites: Sites::default(),
        }
    }
}

/// What the browser's page shows of it.
#[derive(Debug, Clone, Default, Serialize)]
pub struct Shown {
    /// Whether it blocks, on a site nothing was said of.
    on: bool,
    notices: bool,
    /// Says that `notices` are told no, for an editor's page that knows apps where they were only hidden.
    refuses: bool,
    strict: bool,
    /// Whether it blocks on the site in front.
    here: bool,
    /// Whether what it stopped is known (not on Linux, where the engine does not say).
    counts: bool,
}

/// What a page was not let have, until its tab is told.
#[derive(Debug, Default)]
struct Stopped {
    count: u32,
    /// The pictures and frames, which leave a hole where they were to be.
    holes: Vec<String>,
}

pub struct Blocker {
    file: PathBuf,
    /// The lists and what is made of them.
    lists: PathBuf,
    chosen: Chosen,
    /// What judges, once the lists are read. Said to whoever waits for it, and again as anything else is chosen.
    engine: watch::Sender<Option<Arc<Judge>>>,
    stopped: HashMap<u32, Stopped>,
    secrets: disguise::Secrets,
    #[cfg(target_os = "linux")]
    names: cloaked::Names,
    /// Says the lists wanted are others now; none before the first page is up.
    wake: Option<tokio::sync::mpsc::UnboundedSender<()>>,
    /// When the lists were first asked for.
    began: Option<Instant>,
    /// The countries a page was from since the app began.
    seen: HashSet<&'static str>,
}

impl Blocker {
    pub fn load(file: PathBuf) -> Self {
        let chosen = super::history::read(&file).unwrap_or_default();
        Blocker {
            lists: file.with_extension(""),
            file,
            chosen,
            engine: watch::Sender::new(None),
            stopped: HashMap::new(),
            secrets: disguise::Secrets::default(),
            #[cfg(target_os = "linux")]
            names: cloaked::Names::default(),
            wake: None,
            began: None,
            seen: HashSet::new(),
        }
    }

    /// The same with the lists elsewhere: they are nobody's, and stay where the choice does not.
    pub fn with_lists(self, lists: PathBuf) -> Self {
        Blocker { lists, ..self }
    }

    fn blocks_on(&self, page: &str, private: bool) -> bool {
        site_of(page).is_some_and(|site| {
            self.chosen
                .sites
                .of(&site, private)
                .unwrap_or(self.chosen.on)
        })
    }

    /// Whether the page at `page` is kept from knowing its reader again.
    fn is_strict(&self, page: &str, private: bool) -> bool {
        self.chosen.strict && self.blocks_on(page, private)
    }

    /// Whether any page may be.
    fn is_strict_anywhere(&self) -> bool {
        self.chosen.strict && self.is_needed()
    }

    /// The sites that may have other sites' cookies in their pages, those of a private window or of the others. None where
    /// every site may: the engine can keep them out of all sites but some, and not out of some alone.
    pub fn open_to_others(&self, private: bool) -> Option<Vec<String>> {
        let sites = self.chosen.sites.all(private).into_iter();
        (self.chosen.strict && self.chosen.on)
            .then(|| sites.filter(|(_, on)| !on).map(|(site, _)| site).collect())
    }

    /// Whether any page may need it at all.
    pub fn is_needed(&self) -> bool {
        self.chosen.on || self.chosen.sites.all(true).values().any(|on| *on)
    }

    /// What judges the page at `page`, where that is wanted and the lists are read.
    fn engine_for(&self, page: &str, private: bool) -> Option<Arc<Judge>> {
        self.engine
            .borrow()
            .clone()
            .filter(|_| self.blocks_on(page, private))
    }

    pub fn shown(&self, page: Option<&str>, private: bool, counts: bool) -> Shown {
        Shown {
            on: self.chosen.on,
            notices: self.chosen.notices,
            refuses: true,
            strict: self.chosen.strict,
            here: page.is_some_and(|page| self.blocks_on(page, private)),
            counts,
        }
    }

    fn keep(&mut self, next: Chosen) -> Result<(), String> {
        let bytes = serde_json::to_vec(&next).map_err(|error| error.to_string())?;
        history::save(&self.file, &bytes)
            .map_err(|error| format!("That could not be saved: {error}"))?;
        self.choose(next);
        Ok(())
    }

    fn choose(&mut self, next: Chosen) {
        self.chosen = next;
        self.engine.send_modify(|_| {});
    }

    /// The last private window closed.
    pub fn private_gone(&mut self) {
        self.chosen.sites.private_gone();
        self.secrets.private_gone();
        #[cfg(target_os = "linux")]
        self.names.private_gone();
    }

    /// Counts `asked` among what tab `id`'s page was not let have, and answers whether it is the first since it was told.
    #[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
    fn stop(&mut self, id: u32, asked: &Asked) -> bool {
        let stopped = self.stopped.entry(id).or_default();
        stopped.count += 1;
        if matches!(asked.kind, "image" | "subdocument") {
            stopped.holes.push(asked.url.to_string());
        }
        stopped.count == 1
    }
}

/* WHAT WAS CHOSEN. */

/// Blocks on every site nothing was said of, or on none; tells the ones that ask about cookies no, or leaves that to the
/// person (`notices`); and is `strict`, or not, or as it was for a page of the editor's that does not know of it. The page
/// in front is loaded again by it, as the others are when they next are.
pub fn choose(
    app: &AppHandle,
    label: &str,
    on: bool,
    notices: bool,
    strict: Option<bool>,
) -> Result<(), String> {
    let browser = app.state::<Browser>();
    let (is_other, needs_lists) = {
        let mut blocker = browser.blocker();
        let next = Chosen {
            on,
            notices,
            strict: strict.unwrap_or(blocker.chosen.strict),
            sites: blocker.chosen.sites.clone(),
        };
        let was = blocker.chosen.clone();
        let is_strict = next.strict;
        blocker.keep(next)?;
        (
            was.on != on || was.strict != is_strict || was.notices != notices,
            was.notices != notices,
        )
    };
    if needs_lists {
        if let Some(wake) = &browser.blocker().wake {
            let _ = wake.send(());
        }
    }
    turned(app, label, is_other);
    Ok(())
}

/// Blocks on the site in front of `label`, or lets it have what it asks for.
pub fn choose_site(app: &AppHandle, label: &str, on: bool) -> Result<(), String> {
    let browser = app.state::<Browser>();
    let front = browser.hosts().get(label).and_then(|host| {
        let tab = host.site()?;
        Some((tab.url.clone(), host.private.is_some()))
    });
    let (address, private) = front.ok_or("There is no page in front.")?;
    let site = site_of(&address).ok_or("This page is not a site's.")?;
    {
        let mut blocker = browser.blocker();
        let mut next = blocker.chosen.clone();
        let all = next.on;
        if next.sites.tell(&site, on, all, private) {
            blocker.keep(next)?;
        } else {
            blocker.choose(next);
        }
    }
    turned(app, label, true);
    Ok(())
}

/// Every page is judged from here on as was just chosen, and the one in front, where `is_other` for it, anew.
fn turned(app: &AppHandle, label: &str, is_other: bool) {
    let browser = app.state::<Browser>();
    let is_needed = browser.blocker().is_needed();
    let tabs: Vec<(u32, bool)> = browser
        .hosts()
        .values()
        .flat_map(|host| {
            host.tabs
                .list()
                .iter()
                .map(|tab| (tab.id, host.private.is_some()))
        })
        .collect();
    for (id, private) in tabs {
        match view::of(app, &pages::label(id)) {
            Some(View::Webview(page)) => {
                native::watch(app, &page, id, private, is_needed);
                if is_other {
                    native::disguise(app, &page, id, private);
                }
            }
            #[cfg(target_os = "linux")]
            Some(View::Engine(_)) => {
                super::engine::begins_anew(app, id, private);
                if is_other {
                    super::engine::disguise(app, id, private);
                }
            }
            None => {}
        }
    }
    #[cfg(target_os = "linux")]
    super::engine::tell_blocker(app);
    if is_other {
        let front = browser.hosts().get(label).and_then(|host| {
            let tab = host.tabs.get(host.tab()?)?;
            Some((tab.id, tab.url.clone(), host.private.is_some()))
        });
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            #[cfg(windows)]
            third_party::settle(&app).await;
            if let Some((id, url, private)) = front {
                toward(&app, id, private, &url);
                if let Some(page) = view::of(&app, &pages::label(id)) {
                    page.reload();
                }
            }
        });
    }
    let labels: Vec<String> = browser.hosts().keys().cloned().collect();
    for label in labels {
        super::tell(app, &label);
    }
}

/* THE LISTS, READ. */

/// How often what is due is looked for, and how soon again where a list has never come.
const LOOK: Duration = Duration::from_secs(3600);
const LOOK_AGAIN: Duration = Duration::from_secs(180);

/// Reads what is kept of the lists, asks for what is due, and goes on doing so. Once, as the first page is made: an app
/// whose browser nobody opens reads and asks for nothing.
pub fn start(app: &AppHandle) {
    let (wake, mut woken) = tokio::sync::mpsc::unbounded_channel();
    {
        let browser = app.state::<Browser>();
        let mut blocker = browser.blocker();
        if blocker.wake.is_some() {
            return;
        }
        blocker.wake = Some(wake);
        blocker.began = Some(Instant::now());
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let folder = app.state::<Browser>().blocker().lists.clone();
        #[cfg(target_os = "linux")]
        super::engine::dangers::start(&app, folder.join("dangers"));
        let mut shelf = lists::Shelf::open(folder);
        let mut made_for = None;
        loop {
            let wanted = {
                let browser = app.state::<Browser>();
                let blocker = browser.blocker();
                blocker.is_needed().then_some(blocker.chosen.notices)
            }
            .map(|notices| lists::Wanted {
                notices,
                languages: spoken(&app),
            });
            if let Some(wanted) = &wanted {
                let webkit = has_webkit(&app);
                // What is kept first, so a page waits for no answer from anywhere.
                if made_for.as_ref() != Some(&(wanted.clone(), webkit)) {
                    shelf = read(&app, shelf, wanted, webkit).await;
                    made_for = Some((wanted.clone(), webkit));
                }
                if shelf.refresh(wanted).await {
                    shelf = read(&app, shelf, wanted, webkit).await;
                }
            }
            let is_ready =
                wanted.is_none() || app.state::<Browser>().blocker().engine.borrow().is_some();
            let wait = if is_ready { LOOK } else { LOOK_AGAIN };
            let _ = tokio::time::timeout(wait, woken.recv()).await;
        }
    });
}

/// The languages the person's lists are to be for.
pub fn spoken(app: &AppHandle) -> Vec<String> {
    languages::languages(&countries(app))
}

/// The countries most of the sites are from that the person goes to.
fn countries(app: &AppHandle) -> Vec<&'static str> {
    let browser = app.state::<Browser>();
    let history = browser.history();
    languages::countries(history.visits())
}

/// The person went to `url`. The first page of a country may be one whose adverts no list here knows.
pub fn visited(app: &AppHandle, url: &str) {
    let browser = app.state::<Browser>();
    let mut blocker = browser.blocker();
    let is_new = languages::country_at(url).is_some_and(|country| blocker.seen.insert(country));
    if let Some(wake) = blocker.wake.as_ref().filter(|_| is_new) {
        let _ = wake.send(());
    }
}

/// Whether pages are drawn by WebKit, which judges requests itself, by rules of its own kind.
fn has_webkit(app: &AppHandle) -> bool {
    #[cfg(target_os = "linux")]
    {
        !super::engine::is_running(app)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = app;
        false
    }
}

/// The pages are another engine's from here on.
#[cfg(target_os = "linux")]
pub fn redrawn(app: &AppHandle) {
    if let Some(wake) = &app.state::<Browser>().blocker().wake {
        let _ = wake.send(());
    }
}

async fn read(
    app: &AppHandle,
    shelf: lists::Shelf,
    wanted: &lists::Wanted,
    webkit: bool,
) -> lists::Shelf {
    let resources = resources(app);
    let wanted = wanted.clone();
    let judging = app.clone();
    let made = tauri::async_runtime::spawn_blocking(move || {
        let mut built = shelf.build(&wanted, resources, webkit);
        if let Some(built) = &mut built {
            // Before what WebKit takes, which is long in the making.
            let mut judge = Judge::from(std::mem::take(&mut built.engine));
            judge.notices = built.notices.take();
            let browser = judging.state::<Browser>();
            let blocker = browser.blocker();
            blocker.engine.send_replace(Some(Arc::new(judge)));
        }
        #[cfg(target_os = "linux")]
        let rules = built
            .filter(|_| webkit)
            .and_then(|built| Some((built.webkit()?, built.key)));
        #[cfg(not(target_os = "linux"))]
        let rules = webkit;
        (shelf, rules)
    });
    let (shelf, _rules) = match made.await {
        Ok(made) => made,
        Err(error) => {
            eprintln!("browser: the filter lists could not be read: {error}");
            let folder = app.state::<Browser>().blocker().lists.clone();
            return lists::Shelf::open(folder);
        }
    };
    #[cfg(target_os = "linux")]
    if let Some((rules, key)) = _rules {
        native::judge_by(app, key, rules);
    }
    shelf
}

/// The functions and stand-ins a list may name, out of the app's bundle.
fn resources(app: &AppHandle) -> Vec<Resource> {
    app.asset_resolver()
        .get("page/blocker.json".into())
        .and_then(|asset| serde_json::from_slice(asset.bytes()).ok())
        .unwrap_or_default()
}

/* A PAGE. */

/// Tab `id`'s page was made: what it asks for is judged from its first request.
pub fn page_up(app: &AppHandle, page: &Webview, id: u32, private: bool) {
    native::put(app, page, id, private);
    let is_needed = app.state::<Browser>().blocker().is_needed();
    native::watch(app, page, id, private, is_needed);
}

/// Sends tab `id`'s new page to `url`, all it asks for being judged: the first of a run once the engine was told of other
/// sites' cookies.
#[cfg(windows)]
pub fn set_out(app: &AppHandle, page: &Webview, id: u32, private: bool, url: tauri::Url) {
    // The engine keeps those out of a private one by itself.
    let told = (!private).then(|| third_party::told(app)).flatten();
    match told {
        Some(told) => {
            let page = page.clone();
            tauri::async_runtime::spawn(async move {
                told.await;
                native::set_out(&page, id, &url);
            });
        }
        None => native::set_out(page, id, &url),
    }
}

/// Whether anything is to be in a page's frames and workers before they are.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn holds(app: &AppHandle) -> bool {
    app.state::<Browser>().blocker().is_strict_anywhere()
}

/// Whether what draws page `label` says what it was not let have, and is counted by it: every engine but the system's on
/// Linux.
pub fn tells(app: &AppHandle, label: &str) -> bool {
    #[cfg(target_os = "linux")]
    {
        super::engine::sheet(app, label).is_some()
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (app, label);
        cfg!(windows)
    }
}

/// Whether the site of the page at `page` is told that its reader is not to be sold.
#[cfg(target_os = "linux")]
pub fn is_strict(app: &AppHandle, page: &str, private: bool) -> bool {
    app.state::<Browser>().blocker().is_strict(page, private)
}

/// Tab `id`'s page is about to go to `url`: one whose engine takes nothing new on the way is handed now what runs there.
pub fn toward(app: &AppHandle, id: u32, private: bool, url: &str) {
    match view::of(app, &pages::label(id)) {
        Some(View::Webview(page)) => native::toward(app, &page, id, private, url),
        #[cfg(target_os = "linux")]
        Some(View::Engine(_)) => super::engine::handed(app, id, private, url),
        None => {}
    }
}

/// Tab `id`'s page is another now: what was stopped on the last one is not its.
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
pub fn begun(app: &AppHandle, id: u32) {
    let browser = app.state::<Browser>();
    browser.blocker().stopped.remove(&id);
    let told = browser.with_host_of(id, |label, host| {
        let had = host
            .tabs
            .get_mut(id)
            .map(|tab| std::mem::take(&mut tab.blocked));
        (had != Some(0) && host.tab() == Some(id)).then(|| label.to_string())
    });
    if let Some(label) = told.flatten() {
        super::tell(app, &label);
    }
}

/// What one request is for, and whose.
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
pub struct Asked<'a> {
    pub url: &'a str,
    /// The document that asks: the page, or a frame of it.
    pub from: &'a str,
    /// In the engine's words: `script`, `image`, `subdocument` …
    pub kind: &'a str,
    pub method: &'a str,
}

/// What is answered instead.
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
#[derive(Debug, PartialEq)]
pub struct Instead {
    pub status: i32,
    pub kind: String,
    pub body: Vec<u8>,
}

/// How long after the lists were first asked for a request is held for them. The ones kept here are read by then, and one
/// that has yet to come from its site is waited for by no page.
#[cfg(target_os = "linux")]
const WAITS: Duration = Duration::from_secs(3);

/// How much longer what the page at `page` asks for is held, where there is nothing to judge it by yet.
#[cfg(target_os = "linux")]
pub fn waits(app: &AppHandle, page: &str, private: bool) -> Option<Duration> {
    let browser = app.state::<Browser>();
    let blocker = browser.blocker();
    if blocker.engine.borrow().is_some() || !blocker.blocks_on(page, private) {
        return None;
    }
    WAITS.checked_sub(blocker.began?.elapsed())
}

/// Answers once what the page at `page` asks for can be judged, `within` at the latest.
#[cfg(target_os = "linux")]
pub async fn read_within(app: &AppHandle, page: &str, private: bool, within: Duration) {
    let browser = app.state::<Browser>();
    let _ = tokio::time::timeout(within, once_read(&browser.blocker, page, private)).await;
}

/// What `asked`, by tab `id` showing `page`, is answered here instead of by its site; none where it may go.
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
pub fn judged(
    app: &AppHandle,
    id: u32,
    page: &str,
    private: bool,
    asked: &Asked,
) -> Option<Instead> {
    let engine = app.state::<Browser>().blocker().engine_for(page, private)?;
    let instead = instead(&engine, asked)?;
    count(app, id, asked);
    Some(instead)
}

/// Tab `id`'s page was not let have `asked`. Told together: a page of adverts is stopped a hundred times in its first second.
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
fn count(app: &AppHandle, id: u32, asked: &Asked) {
    if !app.state::<Browser>().blocker().stop(id, asked) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(150)).await;
        tell_stopped(&app, id);
    });
}

/// Pure.
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
fn instead(engine: &Engine, asked: &Asked) -> Option<Instead> {
    let request = Request::new(asked.url, asked.from, asked.kind, asked.method).ok()?;
    let found = engine.check_network_request(&request);
    if !found.should_block() {
        return None;
    }
    Some(
        found
            .redirect
            .as_deref()
            .and_then(stand_in)
            .unwrap_or_else(|| nothing(asked.kind)),
    )
}

/// `data:<kind>;base64,<body>`, as the engine hands a stand-in over. Pure.
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
fn stand_in(address: &str) -> Option<Instead> {
    use base64::Engine;
    let (kind, body) = address.strip_prefix("data:")?.split_once(";base64,")?;
    Some(Instead {
        status: 200,
        kind: kind.to_string(),
        body: base64::engine::general_purpose::STANDARD
            .decode(body)
            .ok()?,
    })
}

/// A frame is given an empty page, since an engine draws its own over one that says no; all else is told no, which is what
/// a site's own code is ready for. Pure.
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
fn nothing(kind: &str) -> Instead {
    if kind == "subdocument" {
        Instead {
            status: 200,
            kind: "text/html".into(),
            body: b"<!doctype html><title></title>".to_vec(),
        }
    } else {
        Instead {
            status: 403,
            kind: "text/plain".into(),
            body: Vec::new(),
        }
    }
}

#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
fn tell_stopped(app: &AppHandle, id: u32) {
    let browser = app.state::<Browser>();
    let Some(stopped) = browser.blocker().stopped.remove(&id) else {
        return;
    };
    let told = browser.with_host_of(id, |label, host| {
        let tab = host.tabs.get_mut(id)?;
        let is_first = tab.blocked == 0;
        tab.blocked += stopped.count;
        Some((
            (host.tab() == Some(id)).then(|| label.to_string()),
            is_first,
        ))
    });
    let (label, is_first) = told.flatten().unwrap_or_default();
    if let Some(label) = label {
        super::tell(app, &label);
    }
    // The first is told even where it left no hole: the page knows by it that it has adverts.
    if is_first || !stopped.holes.is_empty() {
        let line = format!(
            "globalThis.intenticLooksBlocked?.({});",
            json!(stopped.holes)
        );
        looks::say_to(app, id, line);
    }
}

/// Whether a window tab `id` was about to open at `url` is an advert.
pub fn is_advert(app: &AppHandle, id: u32, url: &str) -> bool {
    let browser = app.state::<Browser>();
    let from = browser.with_host_of(id, |_, host| {
        let address = host.tabs.get(id).map(|tab| tab.url.clone());
        (address.unwrap_or_default(), host.private.is_some())
    });
    let Some((page, private)) = from else {
        return false;
    };
    let engine = browser.blocker().engine_for(&page, private);
    engine.is_some_and(|engine| {
        let asked = Asked {
            url,
            from: &page,
            kind: "popup",
            method: "GET",
        };
        instead(&engine, &asked).is_some()
    })
}

/* WHAT A PAGE'S SCRIPT ASKS (looks.rs hears it). */

/// How long a page's first question is kept for the lists to be read, shorter than it waits (page.ts `PATIENCE_MS`).
const READING: Duration = Duration::from_secs(8);

/// What to hide in the document at `url`, a page's own or a frame's of the page at `page`, as the package's `Given`. The
/// first page of a start is up before the lists are read, and is answered once they are.
pub async fn hidden(
    app: &AppHandle,
    page: &str,
    private: bool,
    url: String,
    tells: bool,
) -> Option<Value> {
    let browser = app.state::<Browser>();
    let read = once_read(&browser.blocker, page, private);
    let engine = tokio::time::timeout(READING, read).await.ok()??;
    let refuses = refuses(app, page, private);
    tauri::async_runtime::spawn_blocking(move || given(&engine, &url, tells, refuses))
        .await
        .ok()
}

/// Whether the site of the page at `page` is told no where it asks about cookies.
fn refuses(app: &AppHandle, page: &str, private: bool) -> bool {
    let browser = app.state::<Browser>();
    let blocker = browser.blocker();
    blocker.chosen.notices && blocker.blocks_on(page, private)
}

/// Tab `id`'s page, or a frame of it, asked about cookies and was told no.
pub fn refused(app: &AppHandle, id: u32) {
    let told = app
        .state::<Browser>()
        .with_host_of(id, |label, host| {
            let tab = host.tabs.get_mut(id)?;
            let was = std::mem::replace(&mut tab.refused, true);
            (!was && host.tab() == Some(id)).then(|| label.to_string())
        })
        .flatten();
    if let Some(label) = told {
        super::tell(app, &label);
    }
}

/// What judges the page at `page`, as soon as the lists are read; none once it is let have what it asks for.
async fn once_read(blocker: &Mutex<Blocker>, page: &str, private: bool) -> Option<Arc<Judge>> {
    let held = || blocker.lock().unwrap_or_else(PoisonError::into_inner);
    let mut said = held().engine.subscribe();
    while held().blocks_on(page, private) {
        let engine = said.borrow_and_update().clone();
        if engine.is_some() {
            return engine;
        }
        said.changed().await.ok()?;
    }
    None
}

/// The rules no selector says, as the page's script takes them. Pure.
fn of_words(rules: &HashSet<String>) -> Vec<Value> {
    rules
        .iter()
        .filter_map(|rule| serde_json::from_str(rule).ok())
        .collect()
}

/// `refuses`: whether the page's notices about cookies are told no, and hidden with that.
fn given(judge: &Judge, url: &str, tells: bool, refuses: bool) -> Value {
    let found = judge.url_cosmetic_resources(url);
    let (anywhere, own): (Vec<&String>, Vec<&String>) = found
        .hide_selectors
        .iter()
        .partition(|selector| judge.anywhere.contains(*selector));
    let notices = refuses.then(|| {
        let notices = judge.notices.as_ref();
        let found = notices.map(|notices| notices.url_cosmetic_resources(url));
        let found = found.unwrap_or_default();
        json!({ "hide": found.hide_selectors, "rules": of_words(&found.procedural_actions) })
    });
    json!({
        "hide": own,
        "anywhere": anywhere,
        "rules": of_words(&found.procedural_actions),
        "generic": !found.generichide,
        "tells": tells,
        "notices": notices,
    })
}

/// Which of the `pictures` and `frames` a document at `url` asked for it was not let have: where the engine does not say
/// what it stopped, a page asks of those it has nothing to show for.
pub fn stopped(
    app: &AppHandle,
    page: &str,
    private: bool,
    url: &str,
    pictures: Vec<String>,
    frames: Vec<String>,
) -> Option<Vec<String>> {
    let engine = app.state::<Browser>().blocker().engine_for(page, private)?;
    let is_stopped = |asked: &str, kind| {
        let asked = Asked {
            url: asked,
            from: url,
            kind,
            method: "GET",
        };
        instead(&engine, &asked).is_some()
    };
    let pictures = pictures.into_iter().filter(|one| is_stopped(one, "image"));
    let frames = frames
        .into_iter()
        .filter(|one| is_stopped(one, "subdocument"));
    Some(pictures.chain(frames).collect())
}

/// Which of the `classes` and `ids` a document at `url` met are adverts on any site, or notices about cookies, as the
/// package's `Met`.
pub fn hidden_anywhere(
    app: &AppHandle,
    page: &str,
    private: bool,
    url: &str,
    classes: &[String],
    ids: &[String],
) -> Option<Value> {
    let judge = app.state::<Browser>().blocker().engine_for(page, private)?;
    let of = |engine: &Engine| {
        let but = engine.url_cosmetic_resources(url).exceptions;
        engine.hidden_class_id_selectors(classes, ids, &but)
    };
    let notices = judge.notices.as_ref();
    let notices = notices.filter(|_| refuses(app, page, private)).map(of);
    Some(json!({ "hide": of(&judge), "notices": notices.unwrap_or_default() }))
}

/// Music's list rules cover the initial player and JSON.parse. A track change may arrive as
/// text or native XHR JSON, including a batch of player responses. Limit the extra work to
/// those two requests. Keep the ordinary scriptlet and site-exception rules in charge.
fn music_player(resources: Vec<Resource>) -> String {
    use adblock::resources::{InMemoryResourceStorage, ResourceStorage};
    let store = ResourceStorage::from_backend(InMemoryResourceStorage::from_resources(resources));
    let fields = ["", "playerResponse.", "[].playerResponse."]
        .into_iter()
        .flat_map(|at| ["adPlacements", "adSlots", "playerAds"].map(|name| format!("{at}{name}")))
        .collect::<Vec<_>>()
        .join(" ");
    let url = r"/\/youtubei\/v1\/(?:player|get_watch)(?:\?|$)/";
    let rules = ["fetch", "xhr"]
        .map(|via| format!("json-prune-{via}-response, {fields}, , propsToMatch, {url}"));
    store.get_scriptlet_resources(rules.iter().map(|rule| (rule.as_str(), Default::default())))
}

/// What runs in the document at `url` before its own first script, in its own world.
pub fn before(app: &AppHandle, page: &str, private: bool, url: &str) -> Option<String> {
    let judge = app.state::<Browser>().blocker().engine_for(page, private)?;
    let notices = judge
        .notices
        .as_ref()
        .filter(|_| refuses(app, page, private));
    static MUSIC: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    script_for(url, &judge, notices, || {
        MUSIC.get_or_init(|| music_player(resources(app))).clone()
    })
}

fn script_for(
    url: &str,
    engine: &Engine,
    notices: Option<&Engine>,
    music: impl FnOnce() -> String,
) -> Option<String> {
    let address = tauri::Url::parse(url).ok()?;
    let host = address.host_str()?;
    // The filter engine also matches entity labels (music.youtube.com.*). Only this exact
    // host needs the player rules. Install them before the lists can wrap the JSON parser.
    let player = (host == "music.youtube.com").then(music);
    let lists = std::iter::once(engine)
        .chain(notices)
        .map(|engine| engine.url_cosmetic_resources(url).injected_script);
    let script: String = player
        .into_iter()
        .chain(lists)
        .filter(|script| !script.is_empty())
        .map(|script| format!("(() => {{\n{script}\n}})();\n"))
        .collect();
    (!script.is_empty()).then(|| {
        format!(
            "(() => {{\nif (location.hostname !== {}) return;\n{script}\n}})();",
            json!(host)
        )
    })
}

#[cfg(windows)]
#[path = "blocker/webview2.rs"]
pub mod native;

#[cfg(target_os = "linux")]
#[path = "blocker/webkit.rs"]
pub mod native;

#[cfg(not(any(windows, target_os = "linux")))]
pub mod native {
    use tauri::{AppHandle, Webview};

    pub fn put(_: &AppHandle, _: &Webview, _: u32, _: bool) {}
    pub fn watch(_: &AppHandle, _: &Webview, _: u32, _: bool, _: bool) {}
    pub fn disguise(_: &AppHandle, _: &Webview, _: u32, _: bool) {}
    pub fn toward(_: &AppHandle, _: &Webview, _: u32, _: bool, _: &str) {}
    pub fn gone(_: u32) {}
}

/// Tab `id` closed.
pub fn page_gone(app: &AppHandle, id: u32) {
    app.state::<Browser>().blocker().stopped.remove(&id);
    let _ = app.run_on_main_thread(move || native::gone(id));
}

#[cfg(test)]
mod tests {
    use super::*;
    use adblock::lists::{FilterSet, ParseOptions};

    fn engine(list: &str) -> Engine {
        let mut set = FilterSet::new(false);
        set.add_filter_list(list.to_string(), ParseOptions::default());
        Engine::new_with_filter_set(set)
    }

    fn asked<'a>(url: &'a str, kind: &'a str) -> Asked<'a> {
        Asked {
            url,
            from: "https://site.test/",
            kind,
            method: "GET",
        }
    }

    #[test]
    fn an_advert_is_told_no_and_its_frame_is_an_empty_page() {
        let engine = engine("||ads.test^\n@@||ads.test/ok.js$script\n");
        let judged = |url, kind| instead(&engine, &asked(url, kind));
        assert_eq!(
            judged("https://ads.test/a.js", "script").unwrap().status,
            403
        );
        let frame = judged("https://ads.test/a.html", "subdocument").unwrap();
        assert_eq!((frame.status, frame.kind.as_str()), (200, "text/html"));
        assert!(judged("https://ads.test/ok.js", "script").is_none());
        assert!(judged("https://site.test/a.js", "script").is_none());
    }

    #[test]
    fn all_a_page_is_kept_from_is_counted_and_its_holes_are_known_by_the_pages_own_names() {
        let mut blocker = Blocker::load(PathBuf::from("/nowhere/blocker.json"));
        let url = "https://metrics.site.test/a.png";
        assert!(blocker.stop(7, &asked(url, "image")));
        assert!(!blocker.stop(7, &asked("https://metrics.site.test/a.js", "script")));
        assert!(blocker.stop(8, &asked(url, "subdocument")));
        let stopped = &blocker.stopped[&7];
        assert_eq!((stopped.count, &stopped.holes), (2, &vec![url.to_string()]));
    }

    #[test]
    fn music_player_rules_reach_both_transports_on_music_only() {
        use adblock::resources::{MimeType, ResourceType};
        use base64::{prelude::BASE64_STANDARD, Engine as _};
        let engine = engine("");
        let resources = ["fetch", "xhr"].map(|via| Resource {
            name: format!("json-prune-{via}-response.js"),
            aliases: vec![],
            kind: ResourceType::Mime(MimeType::ApplicationJavascript),
            content: BASE64_STANDARD.encode(format!("function {via}Prune() {{}}")),
            dependencies: vec![],
            permission: Default::default(),
        });
        let player = music_player(resources.into());
        let script = |url| script_for(url, &engine, None, || player.clone()).unwrap_or_default();
        let music = script("https://music.youtube.com/watch?v=test");
        for via in ["fetch", "xhr"] {
            assert!(music.contains(&format!("{via}Prune(\"adPlacements")));
        }
        assert!(music.contains("[].playerResponse.adSlots"));
        assert!(script("https://www.youtube.com/").is_empty());
        assert!(script("https://music.youtube.com.test/").is_empty());
    }

    #[test]
    fn a_list_may_ask_for_a_stand_in() {
        let mut engine = engine("||ads.test/lib.js$script,redirect=noopjs\n");
        engine.use_resources(
            serde_json::from_str::<Vec<Resource>>(
                r#"[{"name":"noop.js","aliases":["noopjs"],"kind":{"mime":"application/javascript"},"content":"KCgpPT57fSkoKQ=="}]"#,
            )
            .unwrap(),
        );
        let found = instead(&engine, &asked("https://ads.test/lib.js", "script")).unwrap();
        assert_eq!(found.status, 200);
        assert_eq!(found.kind, "application/javascript");
        assert_eq!(found.body, b"(()=>{})()");
    }

    #[test]
    fn a_page_is_told_what_hides_there_apart_from_what_hides_anywhere() {
        let judge = Judge::from(engine(
            "##div[data-ad]\nsite.test##.promo\nsite.test##.box:has-text(Ad)\nother.test##.other\n",
        ));
        let told = given(&judge, "https://www.site.test/page", true, false);
        assert_eq!(told["hide"], json!([".promo"]));
        assert_eq!(told["anywhere"], json!(["div[data-ad]"]));
        assert_eq!(told["rules"].as_array().map(Vec::len), Some(1));
        assert_eq!(told["generic"], json!(true));
        assert_eq!(told["notices"], Value::Null);
    }

    #[test]
    fn a_notice_about_cookies_is_told_of_apart_and_only_where_it_is_told_no() {
        let mut judge = Judge::from(engine("site.test##.promo\n"));
        let told = |judge: &Judge, refuses| given(judge, "https://site.test/", true, refuses);
        // It is asked of the page even before the lists of notices are here.
        assert_eq!(
            told(&judge, true)["notices"],
            json!({ "hide": [], "rules": [] })
        );
        judge.notices = Some(engine(
            "site.test##.cmp\nsite.test##.box:has-text(cookies)\n",
        ));
        let with = told(&judge, true);
        assert_eq!(with["hide"], json!([".promo"]));
        assert_eq!(with["notices"]["hide"], json!([".cmp"]));
        assert_eq!(with["notices"]["rules"].as_array().map(Vec::len), Some(1));
        assert_eq!(told(&judge, false)["notices"], Value::Null);
    }

    #[test]
    fn a_window_is_judged_by_what_lists_say_of_windows() {
        let engine = engine("||pop.test^$popup\n||ads.test^\n");
        assert!(instead(&engine, &asked("https://pop.test/", "popup")).is_some());
        assert!(instead(&engine, &asked("https://pop.test/", "script")).is_none());
        assert!(instead(&engine, &asked("https://ads.test/", "popup")).is_none());
    }

    #[test]
    fn a_page_up_before_the_lists_are_read_waits_for_them_or_for_a_no() {
        let folder =
            std::env::temp_dir().join(format!("intentic-blocker-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&folder).unwrap();
        let held = Mutex::new(Blocker::load(folder.join("blocker.json")));
        let waits = |then: &dyn Fn()| {
            tauri::async_runtime::block_on(async {
                let read = once_read(&held, "https://a.test/", false);
                tokio::pin!(read);
                tokio::select! {
                    biased;
                    _ = &mut read => panic!("answered before anything was known"),
                    _ = std::future::ready(()) => then(),
                }
                tokio::time::timeout(Duration::from_secs(5), read)
                    .await
                    .expect("it was told")
            })
        };
        let choose = |on| {
            let mut blocker = held.lock().unwrap();
            let next = Chosen {
                on,
                ..blocker.chosen.clone()
            };
            blocker.keep(next).unwrap();
        };
        assert!(waits(&|| choose(false)).is_none());
        choose(true);
        let engine = || Some(Arc::new(Judge::from(engine("||ads.test^\n"))));
        let read = waits(&|| drop(held.lock().unwrap().engine.send_replace(engine())));
        assert!(read.is_some());
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn it_blocks_from_the_first_page_and_a_site_let_through_stays_so() {
        let folder =
            std::env::temp_dir().join(format!("intentic-blocker-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&folder).unwrap();
        let mut blocker = Blocker::load(folder.join("blocker.json"));
        assert!(blocker.blocks_on("https://a.test/", false));
        assert!(!blocker.blocks_on("about:blank", false));
        let mut next = blocker.chosen.clone();
        next.sites.tell("a.test", false, true, false);
        blocker.keep(next).unwrap();
        let again = Blocker::load(folder.join("blocker.json"));
        assert!(!again.blocks_on("https://www.a.test/page", true));
        assert!(again.blocks_on("https://b.test/", false));
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn what_was_saved_before_there_was_stricter_privacy_has_it_and_a_site_let_through_does_not() {
        let folder =
            std::env::temp_dir().join(format!("intentic-blocker-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&folder).unwrap();
        let file = folder.join("blocker.json");
        std::fs::write(
            &file,
            r#"{"on":true,"notices":false,"sites":{"a.test":false}}"#,
        )
        .unwrap();
        let mut blocker = Blocker::load(file);
        assert!(blocker.chosen.notices);
        assert!(blocker.is_strict("https://b.test/", false));
        assert!(!blocker.is_strict("https://a.test/", false));
        assert_eq!(
            blocker.open_to_others(false),
            Some(vec!["a.test".to_string()])
        );
        let mut next = blocker.chosen.clone();
        next.sites.tell("b.test", false, true, true);
        blocker.choose(next);
        // A private choice is told to no one outside of the private windows.
        assert!(!blocker.is_strict("https://b.test/", true));
        let open = |private| blocker.open_to_others(private).map(|sites| sites.len());
        assert_eq!((open(false), open(true)), (Some(1), Some(2)));
        let next = Chosen {
            strict: false,
            ..blocker.chosen.clone()
        };
        blocker.choose(next);
        assert!(!blocker.is_strict("https://b.test/", false) && !blocker.is_strict_anywhere());
        assert_eq!(blocker.open_to_others(false), None);
        std::fs::remove_dir_all(folder).unwrap();
    }
}
