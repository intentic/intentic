//! USER SCRIPTS IN THIS BROWSER: written by a sandbox's agent, installed by the person's own
//! click on a question that shows the code (asking.rs), and run here on every visit to their sites, with the sandbox and the
//! file server gone too. Once installed a script is the person's: it stays when the sandbox that wrote it is let go of.
//!
//! - WHERE one runs is decided each time a page begins, from what is allowed then: its sites are all allowed to read and act,
//!   agents are not paused, and it is on. Nothing is registered with an engine, so nothing outlives a site taken back.
//! - A WORLD OF ITS OWN: the page's document and none of its variables, one per script, so neither the page nor another
//!   script sees it. Its one way out carries lines for its log and the values it keeps, and is there in that world alone.
//! - WHAT NO ENGINE HERE GIVES IT is a content policy of its own. The extension holds a script to the hosts its @connect
//!   names with one, which Chrome enforces per world; WebView2's worlds go by the page's policy, and WebKitGTK's by none. The
//!   question says so, and so does every answer the agent gets.
//! - Never in a private window.
//!
//! The text around a script is the extension's own (`@intentic/browser`, user-scripts/sources.ts), read out of the app's
//! bundle (`page/scripts.json`).

use super::address::origin;
use super::agent_access::{self, Allowed, Mode};
use super::view::{self, View};
use super::{pages, Browser};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};
use tauri::{AppHandle, Manager, Url};

/// The newest this many lines of what a script logged, each this long, and this many a minute: enough to debug the last few
/// page loads, never a history.
const LINES: usize = 100;
const LINE: usize = 1000;
const LINES_A_MINUTE: u32 = 60;

/// What one script may keep, as JSON.
const KEEPS: usize = 256_000;

/// The longest a script may be, as its header's reader has it (user-scripts/header.ts `SOURCE_LIMIT`), in bytes here.
const SOURCE: usize = 1_024_000;

/// What a script's header says of it, read and checked by the file server (`_devices/host-agents`,
/// browser/sandbox-scripts.ts): all the person is asked by, but for its text.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct About {
    pub name: String,
    pub version: String,
    pub description: String,
    /// Match patterns on exactly one site each, and those that leave pages of them out.
    matches: Vec<String>,
    excludes: Vec<String>,
    /// The sites the matches fall on, as origins.
    pub sites: Vec<String>,
    /// The hosts its header names beside them.
    pub connects: Vec<String>,
    /// `document_start`, `document_end` or `document_idle`.
    run_at: String,
    /// Of its whole text.
    pub hash: String,
    /// Where the file is in the sandbox, for the person to see.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
}

/// A script as an agent asks for it to be installed.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Written {
    #[serde(flatten)]
    pub about: About,
    pub source: String,
}

impl Written {
    /// Whether it asks for something that can be shown and run at all: the file server checked it, and this is the browser.
    pub fn sound(&self) -> bool {
        !self.about.name.trim().is_empty()
            && self.source.len() <= SOURCE
            && !self.about.sites.is_empty()
            && self
                .about
                .sites
                .iter()
                .all(|site| origin(site).as_deref() == Some(site))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum By {
    Person,
    Agent,
}

/// An installed script.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Script {
    id: String,
    /// The sandbox that wrote it, by its address and by the name it had then.
    sandbox: String,
    by: String,
    /// Who turned it off: one the person turned off is theirs to turn on again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    off: Option<By>,
    #[serde(flatten)]
    written: Written,
}

/// Why a script does not run now.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "why", content = "site", rename_all = "camelCase")]
enum Stopped {
    Person,
    Agent,
    Paused,
    /// A site of its that agents may not work on any more, or may only read.
    Site(String),
    ReadOnly(String),
}

impl Script {
    fn stopped(&self, allowed: &Allowed) -> Option<Stopped> {
        match self.off {
            Some(By::Person) => return Some(Stopped::Person),
            Some(By::Agent) => return Some(Stopped::Agent),
            None if allowed.paused() => return Some(Stopped::Paused),
            None => {}
        }
        self.written
            .about
            .sites
            .iter()
            .find_map(|site| match allowed.mode(site) {
                Some(Mode::Act) => None,
                Some(Mode::Read) => Some(Stopped::ReadOnly(site.clone())),
                None => Some(Stopped::Site(site.clone())),
            })
    }

    /// Whether it is for the page at `url`.
    fn for_page(&self, url: &Url) -> bool {
        self.written
            .about
            .sites
            .contains(&url.origin().ascii_serialization())
            && self
                .written
                .about
                .matches
                .iter()
                .any(|pattern| matches(pattern, url))
            && !self
                .written
                .about
                .excludes
                .iter()
                .any(|pattern| matches(pattern, url))
    }

    fn world(&self) -> String {
        format!("intentic-script-{}", self.id)
    }

    fn way_out(&self) -> String {
        format!("intenticSay_{}", self.id)
    }
}

/// `*` in `glob` stands for anything. Pure.
fn like(glob: &str, text: &str) -> bool {
    let mut parts = glob.split('*');
    let Some(mut rest) = text.strip_prefix(parts.next().unwrap_or_default()) else {
        return false;
    };
    let Some(last) = parts.next_back() else {
        return rest.is_empty();
    };
    for part in parts {
        match rest.find(part) {
            Some(at) => rest = &rest[at + part.len()..],
            None => return false,
        }
    }
    rest.ends_with(last)
}

/// Whether a match pattern (`https://github.com/*/pulls*`, `*://*.example.com/*`) covers `url`, as a browser reads one: the
/// path with its query, and a port only where the pattern names one. Pure.
fn matches(pattern: &str, url: &Url) -> bool {
    let Some((scheme, rest)) = pattern.split_once("://") else {
        return false;
    };
    let Some(at) = rest.find('/') else {
        return false;
    };
    let (place, path) = rest.split_at(at);
    if !matches!(url.scheme(), "http" | "https") || (scheme != "*" && scheme != url.scheme()) {
        return false;
    }
    let (host, port) = match place.rsplit_once(':') {
        Some((host, port)) => (host, Some(port)),
        None => (place, None),
    };
    if port.is_some_and(|port| {
        url.port_or_known_default().map(|at| at.to_string()) != Some(port.into())
    }) {
        return false;
    }
    let here = url.host_str().unwrap_or_default().to_ascii_lowercase();
    let host = host.to_ascii_lowercase();
    let there = match host.strip_prefix("*.") {
        Some(parent) => {
            here == parent
                || here
                    .strip_suffix(parent)
                    .is_some_and(|rest| rest.ends_with('.'))
        }
        None => host == "*" || host == here,
    };
    let page = match url.query() {
        Some(query) => format!("{}?{query}", url.path()),
        None => url.path().to_string(),
    };
    there && like(path, &page)
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Line {
    at: u64,
    level: String,
    text: String,
    /// The page it came from, without its query: enough to say where, never what was searched for. Empty for a line of the
    /// browser's own.
    page: String,
}

/// What a script logged, newest first, and the values it keeps.
#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Store {
    log: VecDeque<Line>,
    data: Map<String, Value>,
    #[serde(skip)]
    minute: (u64, u32),
}

impl Store {
    fn say(&mut self, line: Line) {
        self.log.push_front(line);
        self.log.truncate(LINES);
    }

    /// Whether another line fits this minute: a script that logs in a loop would otherwise write on every turn of it.
    fn takes_line(&mut self, now: u64) -> bool {
        let minute = now / 60_000;
        let lines = if self.minute.0 == minute {
            self.minute.1 + 1
        } else {
            1
        };
        self.minute = (minute, lines);
        lines <= LINES_A_MINUTE
    }

    /// Refused past its share rather than cut: a value cut short is one the script cannot trust.
    fn keep(&mut self, key: String, value: Option<Value>) -> Result<(), String> {
        let before = match value {
            Some(value) => self.data.insert(key.clone(), value),
            None => self.data.remove(&key),
        };
        let size = serde_json::to_vec(&self.data).map_or(usize::MAX, |bytes| bytes.len());
        if size <= KEEPS {
            return Ok(());
        }
        match before {
            Some(before) => self.data.insert(key, before),
            None => self.data.remove(&key),
        };
        Err(format!(
            "intentic.storage is full for this script: {} kB of {} kB.",
            size / 1000,
            KEEPS / 1000
        ))
    }

    /// The errors of the version installed now: each install and update leaves a line of its own.
    fn errors(&self) -> impl Iterator<Item = &Line> {
        self.log
            .iter()
            .take_while(|line| !line.page.is_empty())
            .filter(|line| line.level == "error")
    }
}

#[derive(Default)]
struct Held {
    scripts: Vec<Script>,
    /// By script, read from its file when it is first asked for.
    stores: BTreeMap<String, Store>,
    /// The list, or a script's store by its id, that its file does not hold yet.
    unsaved: HashSet<String>,
    /// The pages that hear a script already, by tab and script.
    hearing: HashSet<(u32, String)>,
}

/// The name `unsaved` has the list under; no script is called that.
const LIST: &str = "";

pub struct Scripts {
    folder: PathBuf,
    held: Mutex<Held>,
}

impl Scripts {
    pub fn load(app: &AppHandle) -> Self {
        Self::at(app.state::<Browser>().kept.join("scripts"))
    }

    fn at(folder: PathBuf) -> Self {
        let mut scripts: Vec<Script> = read(&folder.join("list.json"));
        // It may have come with a backup, and each is a file's name, which the list's own is not to be.
        scripts.retain(|script| is_file_name(&script.id) && script.id != "list");
        Scripts {
            folder,
            held: Mutex::new(Held {
                scripts,
                ..Held::default()
            }),
        }
    }

    fn held(&self) -> MutexGuard<'_, Held> {
        self.held.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn file_of(&self, id: &str) -> PathBuf {
        self.folder.join(format!("{id}.json"))
    }

    /// What `work` makes of a script's store. Whether it changed is `work`'s to say.
    fn with_store<T>(&self, id: &str, work: impl FnOnce(&mut Store) -> (T, bool)) -> T {
        let mut held = self.held();
        let store = held
            .stores
            .entry(id.to_string())
            .or_insert_with(|| read(&self.file_of(id)));
        let (made, changed) = work(store);
        if changed {
            held.unsaved.insert(id.to_string());
        }
        made
    }

    /// This one of [`Scripts::unsaved`] does not hold it after all.
    pub fn not_saved(&self, file: &Path) {
        let is_list = *file == self.folder.join("list.json");
        let id = file.file_stem().filter(|_| !is_list).unwrap_or_default();
        let id = id.to_string_lossy().into_owned();
        self.held().unsaved.insert(id);
    }

    /// The folder, before anything is written there. Where it cannot be made, that cannot be either, and says so.
    fn made(&self) -> &Path {
        let _ = std::fs::create_dir_all(&self.folder);
        &self.folder
    }

    /// What each file should hold and does not yet. Taken as saved.
    pub fn unsaved(&self) -> Vec<(PathBuf, Vec<u8>)> {
        let mut held = self.held();
        if !held.unsaved.is_empty() {
            self.made();
        }
        std::mem::take(&mut held.unsaved)
            .into_iter()
            .filter_map(|id| {
                if id == LIST {
                    let bytes = serde_json::to_vec(&held.scripts).ok()?;
                    return Some((self.folder.join("list.json"), bytes));
                }
                let bytes = serde_json::to_vec(held.stores.get(&id)?).ok()?;
                Some((self.file_of(&id), bytes))
            })
            .collect()
    }

    /// Tab `tab` has a webview of its own again, or none: what the one before it heard went with it.
    pub fn page_gone(&self, tab: u32) {
        self.held().hearing.retain(|(of, _)| *of != tab);
    }

    /// Whether the page of `tab` is yet to be told to hear `script`; from now on it is taken to.
    fn hears_anew(&self, tab: u32, script: &str) -> bool {
        self.held().hearing.insert((tab, script.to_string()))
    }

    fn mark(&self, id: &str, at: u64, text: String) {
        self.with_store(id, |store| {
            store.say(Line {
                at,
                level: "log".into(),
                text,
                page: String::new(),
            });
            ((), true)
        });
    }
}

/// Whether it is a name in the folder it is looked up in, and no way out of it.
pub(super) fn is_file_name(name: &str) -> bool {
    !name.is_empty() && !name.starts_with('.') && !name.contains(['/', '\\', '\0'])
}

fn read<T: serde::de::DeserializeOwned + Default>(file: &Path) -> T {
    super::history::read(file).unwrap_or_default()
}

fn scripts(app: &AppHandle) -> tauri::State<'_, Scripts> {
    app.state::<Scripts>()
}

/// The list, on disk before anybody is told of it; what cannot be written now is tried again with the logs.
fn save(app: &AppHandle) {
    let scripts = scripts(app);
    {
        let mut held = scripts.held();
        let bytes = serde_json::to_vec(&held.scripts).unwrap_or_default();
        if let Err(error) = super::history::save(&scripts.made().join("list.json"), &bytes) {
            eprintln!("intentic: the browser's scripts could not be saved: {error}");
            held.unsaved.insert(LIST.to_string());
        }
    }
    super::save_soon(app);
    agent_access::tell(app);
}

/* THE CARD. */

/// An installed script as the card shows it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shown {
    id: String,
    by: String,
    name: String,
    version: String,
    description: String,
    sites: Vec<String>,
    connects: Vec<String>,
    on: bool,
    stopped: Option<Stopped>,
    /// How often this version failed, of what its log still holds, and how it did last.
    errors: usize,
    last_error: Option<String>,
}

pub fn shown(app: &AppHandle) -> Vec<Shown> {
    let allowed = agent_access::allowed(app);
    let scripts = scripts(app);
    let installed = scripts.held().scripts.clone();
    let mut shown: Vec<Shown> = installed
        .into_iter()
        .map(|script| {
            let (errors, last_error) = scripts.with_store(&script.id, |store| {
                let last = store.errors().next().map(|line| line.text.clone());
                ((store.errors().count(), last), false)
            });
            Shown {
                stopped: script.stopped(&allowed),
                on: script.off.is_none(),
                id: script.id,
                by: script.by,
                name: script.written.about.name,
                version: script.written.about.version,
                description: script.written.about.description,
                sites: script.written.about.sites,
                connects: script.written.about.connects,
                errors,
                last_error,
            }
        })
        .collect();
    shown.sort_by_key(|script| script.name.to_lowercase());
    shown
}

/// An installed script's code, for the person to read.
pub fn source(app: &AppHandle, id: &str) -> Option<String> {
    let scripts = scripts(app);
    let held = scripts.held();
    let script = held.scripts.iter().find(|script| script.id == id)?;
    Some(script.written.source.clone())
}

/// The person's own press on a question that showed them the code (asking.rs), and nothing else comes here.
pub fn install(
    app: &AppHandle,
    sandbox: &super::sandboxes::Paired,
    written: Written,
    replaces: Option<&str>,
) {
    let hash: String = written.about.hash.chars().take(12).collect();
    let (id, updated) = {
        let scripts = scripts(app);
        let mut held = scripts.held();
        // A second press on the same question installs nothing twice: a sandbox has one script of a name.
        let at = held.scripts.iter().position(|script| match replaces {
            Some(id) => script.id == id,
            None => {
                script.sandbox == sandbox.url && script.written.about.name == written.about.name
            }
        });
        match at {
            Some(at) => {
                held.scripts[at].written = written;
                (held.scripts[at].id.clone(), true)
            }
            // One removed while its update was asked about is installed anew, off nobody's list.
            None => {
                let id = uuid::Uuid::new_v4().simple().to_string()[..16].to_string();
                held.scripts.push(Script {
                    id: id.clone(),
                    sandbox: sandbox.url.clone(),
                    by: sandbox.called(),
                    off: None,
                    written,
                });
                (id, false)
            }
        }
    };
    let did = if updated { "Updated to" } else { "Installed" };
    scripts(app).mark(
        &id,
        super::now(),
        format!("{did} {hash}. Lines from here on are this version's."),
    );
    save(app);
}

/// Turns a script on or off, and says who did. One the person turned off only they turn on.
pub fn turn(app: &AppHandle, id: &str, on: bool, by: By) -> Result<(), String> {
    {
        let scripts = scripts(app);
        let mut held = scripts.held();
        let script = held.scripts.iter_mut().find(|script| script.id == id);
        let script = script.ok_or(NO_SCRIPT)?;
        if on && by == By::Agent && script.off == Some(By::Person) {
            return Err(
                "The person turned that script off, and only they turn it on again.".into(),
            );
        }
        script.off = match (on, script.off) {
            (true, _) => None,
            // Off already by the person stays theirs.
            (false, Some(By::Person)) => Some(By::Person),
            (false, _) => Some(by),
        };
    }
    save(app);
    Ok(())
}

const NO_SCRIPT: &str = "That script is not installed any more.";

/// Removes a script, with what it logged and kept.
pub fn remove(app: &AppHandle, id: &str) -> Result<(), String> {
    let scripts = scripts(app);
    {
        let mut held = scripts.held();
        let before = held.scripts.len();
        held.scripts.retain(|script| script.id != id);
        if held.scripts.len() == before {
            return Err(NO_SCRIPT.into());
        }
        held.stores.remove(id);
        held.unsaved.remove(id);
    }
    let _ = std::fs::remove_file(scripts.file_of(id));
    save(app);
    Ok(())
}

/* A SANDBOX'S AGENT. */

/// The scripts here, as a sandbox's agent is told of them: which are its own, and whether each runs.
pub fn told(app: &AppHandle, sandbox: &str) -> Vec<Value> {
    let allowed = agent_access::allowed(app);
    let scripts = scripts(app);
    let held = scripts.held();
    held.scripts
        .iter()
        .map(|script| {
            json!({
                "id": script.id,
                "name": script.written.about.name,
                "version": script.written.about.version,
                "hash": script.written.about.hash,
                "sites": script.written.about.sites,
                "mine": script.sandbox == sandbox,
                "by": script.by,
                "stopped": script.stopped(&allowed),
            })
        })
        .collect()
}

/// The id of a script of `sandbox`'s own.
pub fn own(app: &AppHandle, sandbox: &str, id: &str) -> Result<String, String> {
    let scripts = scripts(app);
    let held = scripts.held();
    let script = held.scripts.iter().find(|script| script.id == id);
    match script.ok_or(NO_SCRIPT)? {
        script if script.sandbox == sandbox => Ok(script.id.clone()),
        _ => Err("Another sandbox installed that script.".into()),
    }
}

pub fn log(app: &AppHandle, id: &str, clear: bool) -> Value {
    let log = scripts(app).with_store(id, |store| {
        let log = store.log.clone();
        if clear {
            store.log.clear();
        }
        (log, clear)
    });
    if clear {
        super::save_soon(app);
    }
    json!({ "log": log })
}

/// Runs what a sandbox's agent tries on a page standing on `site`, once, in a world of that sandbox's own: `first` one after
/// another, then `last`, the body of an async function answering text, whose answer comes back.
pub fn try_in(
    page: &View,
    sandbox: &super::sandboxes::Paired,
    site: &str,
    first: Vec<String>,
    last: Last,
) {
    let world = format!("intentic-try-{}", sandbox.host());
    run(page, world, None, on_site(site, first), Some(last));
}

/* A PAGE. */

/// The texts around a script: what opens its world, the script itself, and what notices that it did not parse.
type Parts = [String; 3];

/// Where the bundle's texts leave room (`_editor/desktop-app`, vite.page.config.ts).
const HERE_SCRIPT: &str = "__INTENTIC_SCRIPT__";
const HERE_SOURCE: &str = "__INTENTIC_SOURCE__";

/// None where the app is served by the dev server, which its bundle is not in.
fn parts(app: &AppHandle) -> Option<Parts> {
    let asset = app.asset_resolver().get("page/scripts.json".into())?;
    serde_json::from_slice(asset.bytes()).ok()
}

fn around([opening, body, after]: &Parts, script: &Script) -> Vec<String> {
    let about = json!({
        "id": script.id,
        "name": script.written.about.name,
        "version": script.written.about.version,
        "runAt": script.written.about.run_at,
        "say": script.way_out(),
    });
    vec![
        opening.replace(HERE_SCRIPT, &about.to_string()),
        body.replacen(HERE_SOURCE, &script.written.source, 1),
        after.clone(),
    ]
}

/// Follows the page of tab `tab`, just made, for every document it begins. Never a private window's.
pub fn page_up(app: &AppHandle, page: &View, tab: u32) {
    scripts(app).page_gone(tab);
    let began = {
        let app = app.clone();
        move |address: String| page_began(&app, tab, &address)
    };
    match page {
        View::Webview(page) => native::begins(page, began),
        #[cfg(target_os = "linux")]
        View::Engine(_) => super::engine::begins(app, tab, began),
    }
}

/// Runs `sources` one after another in `world` of the document `page` shows, with `say` its way out, and `last` after them.
fn run(page: &View, world: String, say: Option<String>, sources: Vec<String>, last: Option<Last>) {
    match page {
        View::Webview(page) => native::run(page, world, say, sources, last),
        #[cfg(target_os = "linux")]
        View::Engine(sheet) => sheet.run_script(world, say, sources, last),
    }
}

/// Tab `tab` began the document at `address`: every script that is for it and may run now runs.
fn page_began(app: &AppHandle, tab: u32, address: &str) {
    let Some(url) = super::address::web(address) else {
        return;
    };
    let wanted: Vec<Script> = {
        let scripts = scripts(app);
        let held = scripts.held();
        let wanted = held.scripts.iter().filter(|script| script.for_page(&url));
        wanted.cloned().collect()
    };
    if wanted.is_empty() {
        return;
    }
    let allowed = agent_access::allowed(app);
    let (Some(page), Some(parts)) = (view::of(app, &pages::label(tab)), parts(app)) else {
        return;
    };
    let site = url.origin().ascii_serialization();
    for script in wanted {
        if script.stopped(&allowed).is_some() {
            continue;
        }
        let (world, say) = (script.world(), script.way_out());
        if scripts(app).hears_anew(tab, &script.id) {
            let (app, id, own, back) =
                (app.clone(), script.id.clone(), page.clone(), world.clone());
            let hears = move |text: String| {
                if let Some(answer) = heard(&app, tab, &id, &text) {
                    run(&own, back.clone(), None, vec![answer], None);
                }
            };
            match &page {
                View::Webview(page) => native::hear(page, world.clone(), say.clone(), hears),
                #[cfg(target_os = "linux")]
                View::Engine(sheet) => {
                    super::engine::hear_script(sheet.app(), tab, say.clone(), hears)
                }
            }
        }
        let sources = around(&parts, &script);
        run(&page, world, Some(say), on_site(&site, sources), None);
    }
}

/// Each of `sources` as one that runs on `site` alone: a page can leave between the asking and the running. In the line its
/// first is, so what an error says of where it was stays right. Pure.
fn on_site(site: &str, sources: Vec<String>) -> Vec<String> {
    let guard = format!("if (location.origin !== {}) throw 0; ", json!(site));
    sources
        .into_iter()
        .map(|source| format!("{guard}{source}"))
        .collect()
}

/// What a script says by its way out (vite.page.config.ts, on sources.ts `ScriptMessage`).
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase")]
enum Says {
    Log {
        level: String,
        text: String,
    },
    Get {
        n: u32,
        key: String,
    },
    Set {
        n: u32,
        key: String,
        value: Option<Value>,
    },
}

/// The page a line came from, without its query.
fn page_of(address: &str) -> String {
    Url::parse(address)
        .ok()
        .and_then(|url| Some(format!("{}{}", url.host_str()?, url.path())))
        .map(|page| page.chars().take(120).collect())
        .unwrap_or_default()
}

/// Takes one line or value from the script `id` on tab `tab`: what to run in its world for an answer, if it waits for one.
fn heard(app: &AppHandle, tab: u32, id: &str, text: &str) -> Option<String> {
    let says: Says = serde_json::from_str(text).ok()?;
    let scripts = scripts(app);
    let installed = scripts.held().scripts.iter().any(|script| script.id == id);
    let answer = |n: u32, answer: Value| Some(format!("globalThis.intenticHeard({n}, {answer})"));
    let gone = json!({ "ok": false, "message": NO_SCRIPT });
    match says {
        Says::Log { level, text } => {
            if installed {
                let at = super::now();
                let address = app
                    .state::<Browser>()
                    .with_host_of(tab, |_, host| host.tabs.get(tab).map(|tab| tab.url.clone()));
                let page = page_of(&address.flatten().unwrap_or_default());
                let error = level == "error";
                let kept = scripts.with_store(id, |store| {
                    let takes = store.takes_line(at);
                    if takes {
                        store.say(Line {
                            at,
                            level: level.chars().take(8).collect(),
                            text: text.chars().take(LINE).collect(),
                            // Never empty, which a line of the browser's own is.
                            page: if page.is_empty() { "?".into() } else { page },
                        });
                    }
                    (takes, takes)
                });
                if kept {
                    super::save_soon(app);
                }
                // The card shows what fails, not what is logged.
                if kept && error {
                    agent_access::tell(app);
                }
            }
            None
        }
        Says::Get { n, .. } | Says::Set { n, .. } if !installed => answer(n, gone),
        Says::Get { n, key } => {
            let value = scripts.with_store(id, |store| (store.data.get(&key).cloned(), false));
            answer(n, json!({ "ok": true, "value": value }))
        }
        Says::Set { n, key, value } => {
            let kept = scripts.with_store(id, |store| {
                let kept = store.keep(key, value);
                let changed = kept.is_ok();
                (kept, changed)
            });
            super::save_soon(app);
            answer(
                n,
                match kept {
                    Ok(()) => json!({ "ok": true }),
                    Err(message) => json!({ "ok": false, "message": message }),
                },
            )
        }
    }
}

/* THE ENGINES. */

/// The last of what is run, and who waits for what it answers.
pub type Last = (String, pages::Ran);

#[cfg(target_os = "linux")]
mod native {
    use super::Last;
    use gtk::gio;
    use std::cell::RefCell;
    use std::collections::HashMap;
    use tauri::Webview;
    use webkit2gtk::{
        LoadEvent, UserContentInjectedFrames, UserContentManagerExt, UserScript,
        UserScriptInjectionTime, WebViewExt,
    };

    /// What an error of a script's calls the file it was in; a line in it is one of the agent's own file.
    const FILE: &str = "user-script";

    thread_local! {
        /// WebKit forgets a world nothing refers to, and what a script left there with it; a script for that world, added to
        /// no page, refers to it (pages.rs `WORLD_HELD`).
        static HELD: RefCell<HashMap<String, UserScript>> = RefCell::default();
    }

    fn hold(world: &str) {
        HELD.with_borrow_mut(|held| {
            held.entry(world.to_string()).or_insert_with(|| {
                UserScript::for_world(
                    "",
                    UserContentInjectedFrames::TopFrame,
                    UserScriptInjectionTime::End,
                    world,
                    &[],
                    &[],
                )
            });
        });
    }

    /// Says each document the view begins, its address already the view's.
    pub fn begins(page: &Webview, began: impl Fn(String) + 'static + Send) {
        let _ = page.with_webview(move |view| {
            view.inner().connect_load_changed(move |view, event| {
                if let (LoadEvent::Committed, Some(address)) = (event, view.uri()) {
                    began(address.to_string());
                }
            });
        });
    }

    /// Hears `say` in `world` from every page the view shows from now on.
    pub fn hear(
        page: &Webview,
        world: String,
        say: String,
        heard: impl Fn(String) + Send + 'static,
    ) {
        let _ = page.with_webview(move |view| {
            let Some(manager) = view.inner().user_content_manager() else {
                return;
            };
            manager.connect_script_message_received(Some(&say), move |_, said| {
                if let Some(text) = said.js_value() {
                    heard(text.to_string());
                }
            });
            manager.register_script_message_handler_in_world(&say, &world);
        });
    }

    /// Runs `sources` one after another in `world` of the page the view shows, and `last` after them.
    pub fn run(
        page: &Webview,
        world: String,
        _say: Option<String>,
        sources: Vec<String>,
        last: Option<Last>,
    ) {
        let _ = page.with_webview(move |view| {
            hold(&world);
            let view = view.inner();
            for source in sources {
                view.call_async_javascript_function(
                    &source,
                    None,
                    Some(&world),
                    Some(FILE),
                    None::<&gio::Cancellable>,
                    |_| {},
                );
            }
            if let Some((body, said)) = last {
                view.call_async_javascript_function(
                    &body,
                    None,
                    Some(&world),
                    None,
                    None::<&gio::Cancellable>,
                    move |answer| {
                        let _ = said.send(
                            answer
                                .map(|value| value.to_string())
                                .map_err(|error| error.to_string()),
                        );
                    },
                );
            }
        });
    }
}

#[cfg(windows)]
mod native {
    use super::Last;
    use serde_json::{json, Value};
    use tauri::Webview;
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2;
    use webview2_com::{
        take_pwstr, CallDevToolsProtocolMethodCompletedHandler, ContentLoadingEventHandler,
        DevToolsProtocolEventReceivedEventHandler,
    };
    use windows::core::{HSTRING, PWSTR};

    // SAFETY, for every unsafe block here: calls on the controller this webview owns, on the thread that created it,
    // which is where `with_webview` runs its closure and where WebView2 raises its events.

    fn call(
        core: &ICoreWebView2,
        method: &str,
        given: &Value,
        then: impl FnOnce(Result<Value, String>) + 'static,
    ) {
        let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
            move |done, answer: String| {
                then(done.map_err(|error| error.to_string()).and_then(|()| {
                    serde_json::from_str(&answer).map_err(|error| error.to_string())
                }));
                Ok(())
            },
        ));
        unsafe {
            let _ = core.CallDevToolsProtocolMethod(
                &HSTRING::from(method),
                &HSTRING::from(given.to_string()),
                &handler,
            );
        }
    }

    /// Says each document the view begins, its address already the view's.
    pub fn begins(page: &Webview, began: impl Fn(String) + 'static + Send) {
        let _ = page.with_webview(move |view| unsafe {
            let Ok(core) = view.controller().CoreWebView2() else {
                return;
            };
            let mut token = 0i64;
            let _ = core.add_ContentLoading(
                &ContentLoadingEventHandler::create(Box::new(move |core, _| {
                    let mut source = PWSTR::null();
                    if let Some(core) = core {
                        core.Source(&mut source)?;
                        began(take_pwstr(source));
                    }
                    Ok(())
                })),
                &mut token,
            );
        });
    }

    /// Hears `say` from every page the view shows from now on. It is bound to one world as that world is made (`run`), so
    /// nothing else on the page can say it.
    pub fn hear(
        page: &Webview,
        _world: String,
        say: String,
        heard: impl Fn(String) + Send + 'static,
    ) {
        let _ = page.with_webview(move |view| unsafe {
            let Ok(core) = view.controller().CoreWebView2() else {
                return;
            };
            let bound =
                core.GetDevToolsProtocolEventReceiver(&HSTRING::from("Runtime.bindingCalled"));
            let Ok(bound) = bound else {
                return;
            };
            let mut token = 0i64;
            let _ = bound.add_DevToolsProtocolEventReceived(
                &DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |_, args| {
                    let Some(args) = args else {
                        return Ok(());
                    };
                    let mut said = PWSTR::null();
                    args.ParameterObjectAsJson(&mut said)?;
                    let said: Value = serde_json::from_str(&take_pwstr(said)).unwrap_or_default();
                    if said["name"] == say.as_str() {
                        heard(said["payload"].as_str().unwrap_or_default().to_string());
                    }
                    Ok(())
                })),
                &mut token,
            );
        });
    }

    /// Runs `sources` one after another in `world` of the page the view shows, with `say` bound there first, and `last`
    /// after them. The engine takes calls in the order they are made.
    pub fn run(
        page: &Webview,
        world: String,
        say: Option<String>,
        sources: Vec<String>,
        last: Option<Last>,
    ) {
        let _ = page.with_webview(move |view| {
            let Ok(core) = (unsafe { view.controller().CoreWebView2() }) else {
                return;
            };
            let first = core.clone();
            call(&first, "Page.getFrameTree", &json!({}), move |tree| {
                let frame = match tree {
                    Ok(tree) => tree["frameTree"]["frame"]["id"].clone(),
                    Err(_) => return,
                };
                // The same world each time, by its name, for as long as the document is there.
                let made = json!({ "frameId": frame, "worldName": world });
                let second = core.clone();
                call(&second, "Page.createIsolatedWorld", &made, move |made| {
                    let Ok(made) = made else {
                        return;
                    };
                    let context = made["executionContextId"].clone();
                    if let Some(say) = say {
                        let bound = json!({ "name": say, "executionContextId": context });
                        call(&core, "Runtime.addBinding", &bound, |_| {});
                    }
                    for source in sources {
                        let script = json!({ "expression": source, "contextId": context });
                        call(&core, "Runtime.evaluate", &script, |_| {});
                    }
                    let Some((body, said)) = last else {
                        return;
                    };
                    let script = json!({
                        "expression": format!("(async () => {{ {body}\n }})()"),
                        "contextId": context,
                        "awaitPromise": true,
                        "returnByValue": true,
                    });
                    call(&core, "Runtime.evaluate", &script, move |ran| {
                        let _ = said.send(ran.and_then(|ran| {
                            let answer = ran["result"]["value"].as_str().map(str::to_string);
                            answer.ok_or_else(|| "The page did not run it.".to_string())
                        }));
                    });
                });
            });
        });
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
mod native {
    use super::Last;
    use tauri::Webview;

    pub fn begins(_page: &Webview, _began: impl Fn(String) + 'static + Send) {}

    pub fn hear(
        _page: &Webview,
        _world: String,
        _say: String,
        _heard: impl Fn(String) + Send + 'static,
    ) {
    }

    pub fn run(
        _page: &Webview,
        _world: String,
        _say: Option<String>,
        _sources: Vec<String>,
        last: Option<Last>,
    ) {
        if let Some((_, said)) = last {
            let _ = said.send(Err(
                "This computer's browser takes no agents yet.".to_string()
            ));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn written(sites: &[&str], matches: &[&str]) -> Written {
        Written {
            about: About {
                name: "PR sizes".into(),
                version: "1.0".into(),
                description: String::new(),
                matches: matches.iter().map(ToString::to_string).collect(),
                excludes: vec!["*://*/private*".into()],
                sites: sites.iter().map(ToString::to_string).collect(),
                connects: vec!["https://api.github.com".into()],
                run_at: "document_idle".into(),
                hash: "a".repeat(64),
                from: None,
            },
            source: "document.title = 'x';".into(),
        }
    }

    fn script(off: Option<By>) -> Script {
        Script {
            id: "us1".into(),
            sandbox: "https://a.sbx".into(),
            by: "Mine".into(),
            off,
            written: written(&["https://github.com"], &["https://github.com/*/pulls*"]),
        }
    }

    #[test]
    fn a_pattern_covers_the_pages_a_browser_says_it_does() {
        for (pattern, url, covers) in [
            ("https://github.com/*", "https://github.com/", true),
            ("https://github.com/*", "http://github.com/", false),
            ("https://github.com/*", "https://gist.github.com/", false),
            (
                "https://github.com/*/pulls*",
                "https://github.com/a/b/pulls?q=1",
                true,
            ),
            (
                "https://github.com/*/pulls*",
                "https://github.com/a/b/issues",
                false,
            ),
            ("https://github.com/exact", "https://github.com/exact", true),
            (
                "https://github.com/exact",
                "https://github.com/exact/not",
                false,
            ),
            ("*://*.example.com/*", "http://a.b.example.com/x", true),
            ("*://*.example.com/*", "https://example.com/", true),
            ("*://*.example.com/*", "https://notexample.com/", false),
            ("https://*/private*", "https://github.com/private/x", true),
            // A port counts only where the pattern names one.
            ("http://localhost/*", "http://localhost:5173/a", true),
            ("http://localhost:5173/*", "http://localhost:5173/a", true),
            ("http://localhost:5173/*", "http://localhost:3000/a", false),
            ("nonsense", "https://github.com/", false),
        ] {
            let url = Url::parse(url).unwrap();
            assert_eq!(matches(pattern, &url), covers, "{pattern} {url}");
        }
    }

    #[test]
    fn a_script_runs_on_its_own_sites_pages_and_no_others() {
        let script = script(None);
        let on = |url: &str| script.for_page(&Url::parse(url).unwrap());
        assert!(on("https://github.com/a/b/pulls"));
        assert!(!on("https://github.com/a/b"));
        assert!(!on("https://github.com:8443/a/b/pulls"));
        assert!(!on("https://evil.test/a/b/pulls"));
        assert!(!on("https://github.com/private/b/pulls"));
    }

    #[test]
    fn a_script_stops_with_its_site_with_pause_and_with_whoever_turned_it_off() {
        let allowed = |mode: Option<Mode>, paused: bool| {
            let sites = mode.map(|mode| ("https://github.com".to_string(), mode));
            serde_json::from_value::<Allowed>(json!({
                "paused": paused, "sites": sites.into_iter().collect::<BTreeMap<_, _>>()
            }))
            .unwrap()
        };
        let stopped = |off, mode, paused| script(off).stopped(&allowed(mode, paused));
        let site = || "https://github.com".to_string();
        assert_eq!(stopped(None, Some(Mode::Act), false), None);
        assert_eq!(
            stopped(None, Some(Mode::Read), false),
            Some(Stopped::ReadOnly(site()))
        );
        assert_eq!(stopped(None, None, false), Some(Stopped::Site(site())));
        assert_eq!(stopped(None, Some(Mode::Act), true), Some(Stopped::Paused));
        assert_eq!(
            stopped(Some(By::Person), Some(Mode::Act), false),
            Some(Stopped::Person)
        );
        assert_eq!(
            serde_json::to_value(Stopped::ReadOnly(site())).unwrap(),
            json!({ "why": "readOnly", "site": "https://github.com" })
        );
        assert_eq!(
            serde_json::to_value(Stopped::Paused).unwrap(),
            json!({ "why": "paused" })
        );
    }

    #[test]
    fn what_is_asked_for_names_its_sites_as_they_are_allowed() {
        assert!(written(&["https://github.com"], &[]).sound());
        for sites in [
            &[][..],
            &["https://github.com/*"],
            &["github.com"],
            &["file:///x"],
        ] {
            assert!(!written(sites, &[]).sound(), "{sites:?}");
        }
    }

    #[test]
    fn a_scripts_text_goes_in_as_it_is_and_only_where_there_is_room_for_it() {
        let parts: Parts = [
            "open(__INTENTIC_SCRIPT__, __INTENTIC_SCRIPT__)".into(),
            "run(() => {__INTENTIC_SOURCE__\n})".into(),
            "after()".into(),
        ];
        let mut script = script(None);
        script.written.source = "say('__INTENTIC_SOURCE__')".into();
        let around = around(&parts, &script);
        assert_eq!(around[0].matches(r#""say":"intenticSay_us1""#).count(), 2);
        assert_eq!(around[1], "run(() => {say('__INTENTIC_SOURCE__')\n})");
        assert_eq!(around[2], "after()");
        assert_eq!(
            on_site("https://a.test", around)[2],
            r#"if (location.origin !== "https://a.test") throw 0; after()"#
        );
    }

    #[test]
    fn a_store_keeps_its_share_and_its_newest_lines_and_reads_back() {
        let folder = std::env::temp_dir().join(format!("intentic-scripts-{}", std::process::id()));
        let scripts = Scripts::at(folder.clone());
        scripts.held().scripts.push(script(None));
        scripts.held().unsaved.insert(LIST.into());
        let line = |level: &str, page: &str| Line {
            at: 1,
            level: level.into(),
            text: "x".into(),
            page: page.into(),
        };
        scripts.with_store("us1", |store| {
            assert_eq!(store.keep("a".into(), Some(json!(1))), Ok(()));
            assert!(store
                .keep("a".into(), Some(json!("x".repeat(KEEPS))))
                .is_err());
            assert_eq!(store.data.get("a"), Some(&json!(1)));
            assert_eq!(store.keep("a".into(), None), Ok(()));
            assert!(store.data.is_empty());
            store.keep("b".into(), Some(json!({ "c": [1] }))).unwrap();
            // The errors of the version before are not this one's.
            store.say(line("error", "github.com/"));
            store.say(line("log", ""));
            assert_eq!(store.errors().count(), 0);
            store.say(line("error", "github.com/"));
            assert_eq!(store.errors().count(), 1);
            for _ in 0..LINES * 2 {
                store.say(line("log", "github.com/"));
            }
            assert_eq!(store.log.len(), LINES);
            assert!((0..LINES_A_MINUTE).all(|_| store.takes_line(5)));
            assert!(!store.takes_line(5));
            assert!(store.takes_line(60_005));
            ((), true)
        });
        // One whose file would be the list's own is none.
        let mut other = script(None);
        other.id = "list".into();
        scripts.held().scripts.push(other);
        // What could not be written is there to be written the next time.
        for (file, _) in scripts.unsaved() {
            scripts.not_saved(&file);
        }
        let unsaved = scripts.unsaved();
        assert_eq!(unsaved.len(), 2);
        for (file, bytes) in unsaved {
            std::fs::write(file, bytes).unwrap();
        }
        assert!(scripts.unsaved().is_empty());
        let again = Scripts::at(folder.clone());
        assert_eq!(again.held().scripts, [script(None)]);
        assert_eq!(
            again.with_store("us1", |store| (store.data.get("b").cloned(), false)),
            Some(json!({ "c": [1] }))
        );
        std::fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn a_page_is_named_without_what_was_searched_for() {
        assert_eq!(page_of("https://a.test/x/y?q=secret#z"), "a.test/x/y");
        assert_eq!(page_of("nonsense"), "");
    }

    #[test]
    fn a_page_hears_a_script_once_until_it_is_another_page() {
        let folder = std::env::temp_dir().join(format!("intentic-hears-{}", std::process::id()));
        let scripts = Scripts::at(folder);
        assert!(scripts.hears_anew(1, "a"));
        assert!(!scripts.hears_anew(1, "a"));
        assert!(scripts.hears_anew(1, "b") && scripts.hears_anew(2, "a"));
        scripts.page_gone(1);
        assert!(scripts.hears_anew(1, "a") && !scripts.hears_anew(2, "a"));
    }
}
