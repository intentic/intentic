//! THE COMPUTER'S OWN WAY INTO THIS BROWSER, on Intentic OS alone: a socket the device agent (`_devices/machine`) drives its
//! pages by, as it drives a Chromium's by its debugging port elsewhere. That port would be anybody's on this computer, and
//! this socket is in a folder of the person's alone.
//!
//! Which computer's agents may do what is that computer's card's, read by the device agent before it asks here: it clicks and
//! types on this very screen by the same switches. What is the browser's own to say holds here as well: agents paused, a site
//! turned off, no page of Intentic's, none in a private window, and no file. An agent's scripts run in a world of their own ([`WORLD`]),
//! which the page neither sees nor reaches, and no method here answers with a cookie or what a site stores.
//!
//! JSON, a line each way: `{"id":1,"do":"look"}` is answered `{"id":1,"is":…}` or `{"id":1,"error":"…"}`, in whichever order
//! they are done, and what happens in a tab that is heard comes as `{"tab":3,"method":"…","params":{…}}`, its end as
//! `{"tab":3,"gone":true}`.

use super::super::accounts;
use super::super::agent_access::{self, PAUSED};
use super::super::asking::{self, Deed, Question};
use super::super::sandboxes::Paired;
use super::super::tabs::Tab;
use super::super::view::View;
use super::super::{act_on, address, do_act, pages, screen, Act, Browser};
use super::protocol::{awake, call, document, world, PAGE};
use crate::labels::SYSTEM_SETTINGS;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io::{self, BufRead, BufReader, ErrorKind, Write};
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, Url};
use tokio::sync::oneshot;

/// Which words are spoken here (`_devices/browser`, intentic-browser.ts): raised with a change an older agent cannot follow.
const SPEAKS: u32 = 1;

/// The world an agent's scripts run in.
const WORLD: &str = "intentic-device";

/// How long after the last thing asked of it a page is let be: out of sight again, where it was.
const LETS_BE: Duration = Duration::from_secs(20);

/// The longest anything asked of a page is waited for: a script that never ends is not woken for ever.
const LONGEST: Duration = Duration::from_secs(300);

const OFF: &str = "The person at this computer turned agents off for that site, in the address bar's Agents card.";
const NOT_HERE: &str = "Intentic Browser does not do that.";
const THEIRS: &str =
    "That tab is the person's own, and stays on its page: open the address in a tab of your own.";
const APART: &str = "No script of an agent's own runs in this page: it is signed in as the person. One runs on a page of this computer (localhost).";

/// What may be asked of a page as the engine's own protocol has it. Nothing that reads what a site keeps, hears the network,
/// or reaches past the page.
const MAY: &[&str] = &[
    "Console.disable",
    "Console.enable",
    "DOM.setFileInputFiles",
    "Input.dispatchKeyEvent",
    "Input.dispatchMouseEvent",
    "Input.insertText",
    "Log.disable",
    "Log.enable",
    "Page.captureScreenshot",
    "Page.getLayoutMetrics",
    "Page.getNavigationHistory",
    "Page.handleJavaScriptDialog",
    "Page.navigate",
    "Page.navigateToHistoryEntry",
    "Page.reload",
    "Page.setInterceptFileChooserDialog",
    "Runtime.evaluate",
    "Runtime.releaseObject",
];

/// What is told of a tab that is heard. Never what a page says to the app itself.
const TOLD: &[&str] = &[
    "Console.messageAdded",
    "Log.entryAdded",
    "Page.fileChooserOpened",
    "Page.frameNavigated",
    OPENS,
    CLOSES,
    "Page.navigatedWithinDocument",
];
const OPENS: &str = "Page.javascriptDialogOpening";
const CLOSES: &str = "Page.javascriptDialogClosed";

struct Heard {
    id: u64,
    tabs: HashSet<u32>,
    say: mpsc::Sender<String>,
}

#[derive(Default)]
struct Held {
    heard: Vec<Heard>,
    /// Who waits for what a window's own page was asked of itself.
    reads: HashMap<u64, oneshot::Sender<Value>>,
    /// The question a page stands still for, by its tab.
    dialogs: HashMap<u32, Value>,
    /// When each tab an agent works in was last asked something.
    works: HashMap<u32, Instant>,
}

#[derive(Default)]
pub struct ByDevice {
    held: Mutex<Held>,
    next: AtomicU64,
}

impl ByDevice {
    fn held(&self) -> MutexGuard<'_, Held> {
        self.held.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Held {
    /// Whether `tab` was let be until now.
    fn worked(&mut self, tab: u32, now: Instant) -> bool {
        self.works.insert(tab, now).is_none()
    }

    /// How long yet until `tab` is to be let be; none once it is.
    fn rests_in(&mut self, tab: u32, now: Instant) -> Option<Duration> {
        let since = now.saturating_duration_since(*self.works.get(&tab)?);
        let left = LETS_BE.checked_sub(since).filter(|left| !left.is_zero());
        if left.is_none() {
            self.works.remove(&tab);
        }
        left
    }

    fn told(&mut self, tab: u32, method: &str, given: &Value) {
        match method {
            OPENS => drop(self.dialogs.insert(tab, given.clone())),
            CLOSES => drop(self.dialogs.remove(&tab)),
            _ => {}
        }
        if !TOLD.contains(&method) || self.heard.iter().all(|by| !by.tabs.contains(&tab)) {
            return;
        }
        let line = json!({ "tab": tab, "method": method, "params": given }).to_string();
        for by in self.heard.iter().filter(|by| by.tabs.contains(&tab)) {
            let _ = by.say.send(line.clone());
        }
    }

    fn gone(&mut self, tab: u32) {
        self.dialogs.remove(&tab);
        self.works.remove(&tab);
        for by in &mut self.heard {
            if by.tabs.remove(&tab) {
                let _ = by.say.send(json!({ "tab": tab, "gone": true }).to_string());
            }
        }
    }
}

/// `method` happened in the page of tab `id` (page.rs).
pub(super) fn heard(app: &AppHandle, id: u32, session: &str, method: &str, given: &Value) {
    if let (PAGE, Some(by)) = (session, app.try_state::<ByDevice>()) {
        by.held().told(id, method, given);
    }
}

/// When an agent last asked something of the page of tab `id`; none once it was let be.
pub(super) fn worked_at(app: &AppHandle, id: u32) -> Option<Instant> {
    app.try_state::<ByDevice>()?.held().works.get(&id).copied()
}

pub(super) fn gone(app: &AppHandle, id: u32) {
    if let Some(by) = app.try_state::<ByDevice>() {
        by.held().gone(id);
    }
}

/* THE SOCKET. */

/// The contract's `INTENTIC_BROWSER_SOCKET`, in the session's own folder.
fn socket_in(session: &Path) -> PathBuf {
    session.join("intentic").join("browser.sock")
}

/// A socket at `at`, in a folder nobody else on this computer may open.
fn listen(at: &Path) -> io::Result<UnixListener> {
    if let Some(folder) = at.parent() {
        match std::fs::DirBuilder::new().mode(0o700).create(folder) {
            Err(error) if error.kind() != ErrorKind::AlreadyExists => return Err(error),
            _ => std::fs::set_permissions(folder, std::fs::Permissions::from_mode(0o700))?,
        }
    }
    // What the app left behind that ended before this one: there is one of it at a time.
    match std::fs::remove_file(at) {
        Err(error) if error.kind() != ErrorKind::NotFound => return Err(error),
        _ => {}
    }
    let listener = UnixListener::bind(at)?;
    std::fs::set_permissions(at, std::fs::Permissions::from_mode(0o600))?;
    Ok(listener)
}

pub fn start(app: &AppHandle) {
    let Some(session) = std::env::var_os("XDG_RUNTIME_DIR").filter(|session| !session.is_empty())
    else {
        return;
    };
    let listener = match listen(&socket_in(Path::new(&session))) {
        Ok(listener) => listener,
        Err(error) => {
            eprintln!("intentic: the device agent has no way into the browser: {error}");
            return;
        }
    };
    agent_access::pause_what_was_not_said(app);
    app.manage(ByDevice::default());
    let app = app.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let app = app.clone();
            std::thread::spawn(move || {
                let _ = serve(&app, stream);
            });
        }
    });
}

#[derive(Deserialize)]
struct Line {
    id: u64,
    #[serde(flatten)]
    asked: Asked,
}

fn serve(app: &AppHandle, stream: UnixStream) -> io::Result<()> {
    let (say, lines) = mpsc::channel::<String>();
    let mut to = stream.try_clone()?;
    std::thread::spawn(move || {
        for line in lines {
            if to.write_all(format!("{line}\n").as_bytes()).is_err() {
                return;
            }
        }
    });
    let by = app.state::<ByDevice>();
    let id = by.next.fetch_add(1, Ordering::Relaxed);
    by.held().heard.push(Heard {
        id,
        tabs: HashSet::new(),
        say: say.clone(),
    });
    let _ = say.send(json!({ "ready": true, "speaks": SPEAKS }).to_string());
    for line in BufReader::new(stream).lines() {
        let Ok(line) = line else {
            break;
        };
        match serde_json::from_str::<Line>(&line) {
            Ok(Line { id: number, asked }) => {
                let (app, say) = (app.clone(), say.clone());
                // Each by itself: a page that stands still for a question answers what was asked of it once that is answered.
                tauri::async_runtime::spawn(async move {
                    let said = match answer(&app, id, asked).await {
                        Ok(is) => json!({ "id": number, "is": is }),
                        Err(error) => json!({ "id": number, "error": error }),
                    };
                    let _ = say.send(said.to_string());
                });
            }
            Err(error) => {
                let number = serde_json::from_str::<Value>(&line).map(|line| line["id"].clone());
                let said = format!("{NOT_HERE} ({error})");
                let said = json!({ "id": number.unwrap_or_default(), "error": said });
                let _ = say.send(said.to_string());
            }
        }
    }
    by.held().heard.retain(|heard| heard.id != id);
    Ok(())
}

/* WHAT IS ASKED. */

/// The sandbox whose agent it is, as it is asked about.
#[derive(Debug, PartialEq, Deserialize)]
struct Who {
    url: String,
    name: Option<String>,
}

#[derive(Debug, PartialEq, Deserialize)]
#[serde(tag = "do", rename_all = "camelCase")]
enum Asked {
    /// What is open, whether agents are paused, and what the person said of a site.
    Look,
    /// What can be pressed in the app's own page of the window the compositor knows by this title, and which of the web's
    /// stand in it where.
    Shell {
        title: String,
    },
    /// A tab of the agent's own, behind what the person has in front.
    Open {
        url: String,
    },
    /// The tab in front of the person, on its own monitor.
    Front {
        tab: u32,
    },
    /// One an agent opened.
    Close {
        tab: u32,
    },
    /// What happens in the tab is told from now on: answered with the question its page stands still for, if any.
    Hear {
        tab: u32,
    },
    Leave {
        tab: u32,
    },
    Call {
        tab: u32,
        method: String,
        #[serde(default)]
        params: Value,
        /// A script of the agent's own, run among the page's: on a page of this computer alone.
        #[serde(default)]
        own: bool,
    },
    /// May the agent do `deed` in the tab, this once? Asked of the person, in the browser.
    Ask {
        tab: u32,
        by: Who,
        deed: Deed,
    },
    /// What a call of an agent's was, for the card's list.
    Did {
        by: String,
        tool: String,
        what: Option<String>,
        site: Option<String>,
        ok: bool,
    },
}

impl Asked {
    /// Whether it is an agent's work, which Pause stops.
    fn works(&self) -> bool {
        !matches!(self, Asked::Look | Asked::Leave { .. } | Asked::Did { .. })
    }
}

async fn answer(app: &AppHandle, by: u64, asked: Asked) -> Result<Value, String> {
    let works = asked.works();
    let stopped = || works && agent_access::allowed(app).paused();
    if stopped() {
        return Err(PAUSED.to_string());
    }
    let answer = carry_out(app, by, asked).await;
    // Paused while it ran: what it read stays here.
    if stopped() {
        return Err(PAUSED.to_string());
    }
    answer
}

async fn carry_out(app: &AppHandle, by: u64, asked: Asked) -> Result<Value, String> {
    match asked {
        Asked::Look => Ok(agent_access::look(app)),
        Asked::Shell { title } => shell(app, &title).await,
        Asked::Open { url } => {
            let url = agent_access::page_at(app, &url)?;
            on(app, &url, None)?;
            let tab = agent_access::open(app, None, &url)?;
            agent_access::page_of(app, tab).await?;
            Ok(json!({ "tab": tab }))
        }
        Asked::Front { tab } => {
            let label = let_on(app, tab)?.0;
            act_on(app, &label, Act::LookAt { id: tab });
            Ok(Value::Null)
        }
        Asked::Close { tab } => {
            let (label, held) = agent_access::tab_of(app, tab)?;
            if !held.agent {
                return Err("That tab is the person's own: leave it open.".into());
            }
            do_act(app, &label, Act::Close { id: tab });
            Ok(Value::Null)
        }
        Asked::Hear { tab } => {
            let_on(app, tab)?;
            agent_access::page_of(app, tab).await?;
            let door = app.state::<ByDevice>();
            let mut held = door.held();
            if let Some(heard) = held.heard.iter_mut().find(|heard| heard.id == by) {
                heard.tabs.insert(tab);
            }
            Ok(json!({ "dialog": held.dialogs.get(&tab) }))
        }
        Asked::Leave { tab } => {
            let door = app.state::<ByDevice>();
            if let Some(heard) = door.held().heard.iter_mut().find(|heard| heard.id == by) {
                heard.tabs.remove(&tab);
            }
            Ok(Value::Null)
        }
        Asked::Call {
            tab,
            method,
            params,
            own,
        } => asked_of(app, tab, &method, params, own).await,
        Asked::Ask { tab, by, deed } => {
            let (_, held) = let_on(app, tab)?;
            let site = agent_access::site_of(&held).ok_or("That is not a web page.")?;
            let sandbox = Paired {
                url: by.url,
                token: String::new(),
                name: by.name,
                id: None,
            };
            let about = held.url;
            let deed = Question::Deed { site, about, deed };
            let answer = asking::once(app, &sandbox, deed).await?;
            Ok(json!({ "answer": answer }))
        }
        Asked::Did {
            by,
            tool,
            what,
            site,
            ok,
        } => {
            agent_access::did(app, by, tool, what, site, ok);
            Ok(Value::Null)
        }
    }
}

/// What a window's own page is asked, and the command one of the engine's answers with (window.rs `called`).
const READS: &str = include_str!("shell.js");
pub const READ: &str = "shell_read";
const READS_WITHIN: Duration = Duration::from_secs(3);
const NO_LIST: &str =
    "That window says nothing of its controls. Use a screenshot and its coordinates.";

/// Read of the browser's own page of a window, and of System settings. No other window of the app's is: those ask the
/// person something.
async fn shell(app: &AppHandle, title: &str) -> Result<Value, String> {
    let is_it = |nth: u8| screen::title(nth) == title;
    let strips = screen::all();
    let strip = strips.into_iter().find(|(_, nth, _)| is_it(*nth));
    let read = match strip.and_then(|(label, ..)| super::sheet(app, &label)) {
        Some(sheet) => read_strip(app, &sheet).await?,
        None => read_settings(app, title).await?,
    };
    read.ok_or_else(|| "That window did not answer.".to_string())
}

async fn read_strip(app: &AppHandle, sheet: &super::Sheet) -> Result<Option<Value>, String> {
    let pages = {
        let browser = app.state::<Browser>();
        let hosts = browser.hosts();
        let host = hosts.get(sheet.label());
        let host = host.ok_or("That window has no tabs yet.")?;
        if host.private.is_some() {
            return Err("That is a private window, which is the person's alone.".into());
        }
        let panes = host.tabs.panes();
        let on = panes.iter().filter_map(|(id, _)| {
            let tab = host.tabs.get(*id)?;
            address::page(&tab.url)?;
            let at = host.stage.pane_of(*id, &panes)?;
            Some(json!({
                "tab": id, "title": tab.title, "x": at.x, "y": at.y, "width": at.width, "height": at.height,
            }))
        });
        on.collect::<Vec<Value>>()
    };
    let (say, heard) = oneshot::channel();
    let door = app.state::<ByDevice>();
    let ask = door.next.fetch_add(1, Ordering::Relaxed);
    door.held().reads.insert(ask, say);
    sheet.eval(&format!(
        "void fetch(\"/__call/{READ}\", {{ method: \"POST\", body: JSON.stringify({{ ask: {ask}, shell: {READS} }}) }});"
    ));
    let read = tokio::time::timeout(READS_WITHIN, heard).await;
    door.held().reads.remove(&ask);
    let read = read.ok().and_then(Result::ok);
    Ok(read.map(|mut read| {
        read["pages"] = json!(pages);
        read
    }))
}

async fn read_settings(app: &AppHandle, title: &str) -> Result<Option<Value>, String> {
    let page = app
        .get_webview_window(SYSTEM_SETTINGS)
        .filter(|window| window.title().is_ok_and(|held| held == title))
        .and_then(|_| app.get_webview(SYSTEM_SETTINGS))
        .ok_or(NO_LIST)?;
    let (say, heard) = oneshot::channel();
    pages::run(
        &View::Webview(page),
        format!("return JSON.stringify({READS});"),
        say,
    );
    let read = tokio::time::timeout(READS_WITHIN, heard).await;
    let read = read.ok().and_then(Result::ok).transpose()?;
    let read = read.and_then(|read| serde_json::from_str::<Value>(&read).ok());
    Ok(read.map(|mut read| {
        read["pages"] = json!([]);
        read
    }))
}

/// The page of a window says what can be pressed in it.
pub fn read(app: &AppHandle, bytes: &[u8]) {
    #[derive(Deserialize)]
    struct Read {
        ask: u64,
        shell: Value,
    }
    if let Ok(read) = serde_json::from_slice::<Read>(bytes) {
        let waits = app.state::<ByDevice>().held().reads.remove(&read.ask);
        if let Some(waits) = waits {
            let _ = waits.send(read.shell);
        }
    }
}

/// Tab `tab` and its window, where agents are not turned off for the site it is on.
fn let_on(app: &AppHandle, tab: u32) -> Result<(String, Tab), String> {
    let (label, held) = agent_access::tab_of(app, tab)?;
    match agent_access::site_of(&held) {
        Some(site) if agent_access::allowed(app).is_off(&site) => Err(OFF.to_string()),
        _ => Ok((label, held)),
    }
}

/// The same of an address, before a tab signed in with `account` goes to it.
fn on(app: &AppHandle, url: &Url, account: Option<u32>) -> Result<(), String> {
    let site = accounts::site(&url.origin().ascii_serialization(), account);
    match agent_access::allowed(app).is_off(&site) {
        true => Err(OFF.to_string()),
        false => Ok(()),
    }
}

/// Whether `method` is one to answer for `tab`, and what it is answered with where not. Pure.
fn may(tab: &Tab, method: &str, own: bool) -> Result<(), &'static str> {
    if !MAY.contains(&method) {
        return Err(NOT_HERE);
    }
    if method == "Page.navigate" && !tab.agent {
        return Err(THEIRS);
    }
    if own && !is_of_this_computer(&tab.url) {
        return Err(APART);
    }
    Ok(())
}

/// Whether a page comes from this very computer, as one somebody is building does. Pure.
fn is_of_this_computer(url: &str) -> bool {
    let Ok(url) = Url::parse(url) else {
        return false;
    };
    matches!(url.scheme(), "http" | "https")
        && url.host_str().is_some_and(|host| {
            matches!(host, "localhost" | "127.0.0.1" | "[::1]") || host.ends_with(".localhost")
        })
}

async fn asked_of(
    app: &AppHandle,
    tab: u32,
    method: &str,
    mut params: Value,
    own: bool,
) -> Result<Value, String> {
    let (_, held) = agent_access::tab_of(app, tab)?;
    may(&held, method, own)?;
    if method == "Page.navigate" {
        // It may leave a page that is none to work on.
        let url = agent_access::page_at(app, params["url"].as_str().unwrap_or_default())?;
        on(app, &url, held.account)?;
        params = json!({ "url": url.as_str() });
    } else {
        let_on(app, tab)?;
        agent_access::page_of(app, tab).await?;
    }
    works(app, tab, held.agent);
    let answer = async {
        if method == "Runtime.evaluate" && !own {
            params["contextId"] = world_of(app, &held).await?;
        }
        call(app, tab, PAGE, method, params).heard().await
    };
    tokio::time::timeout(LONGEST, awake(app, tab, answer))
        .await
        .unwrap_or_else(|_| Err("The page did not answer.".into()))
}

/// The world agents' scripts have in tab `tab`'s document, once that is known to be no page of Intentic's: the tab may stand
/// on another by now than when it was looked at.
async fn world_of(app: &AppHandle, tab: &Tab) -> Result<Value, String> {
    let (account, tab) = (tab.account, tab.id);
    let frame = document(app, tab, PAGE).await?;
    let world = world(app, tab, PAGE, frame, WORLD).await?;
    let given =
        json!({ "expression": "location.origin", "contextId": world, "returnByValue": true });
    let at = call(app, tab, PAGE, "Runtime.evaluate", given)
        .heard()
        .await?;
    match at["result"]["value"].as_str() {
        Some(site) if agent_access::never(app, site) => Err(agent_access::OWN.to_string()),
        Some(site) => match Url::parse(site) {
            Ok(url) => on(app, &url, account).map(|()| world),
            // A page of nowhere: a blank one, or one made in place.
            Err(_) => Ok(world),
        },
        None => Err(agent_access::OWN.to_string()),
    }
}

/// Whether the page of `tab` takes itself to be in front of somebody wherever it is.
fn in_front(app: &AppHandle, tab: u32, on: bool) {
    let given = json!({ "enabled": on });
    call(app, tab, PAGE, "Emulation.setFocusEmulationEnabled", given);
}

/// An agent is at work in `tab`: until it has been let be, the page takes itself to be in front of somebody, as its own tabs
/// always do. One that knows itself out of sight puts off what it was asked. It still draws nothing there: a picture of it, or
/// the pointer over it, wants it in front (`Asked::Front`).
fn works(app: &AppHandle, tab: u32, is_agents: bool) {
    let is_new = app.state::<ByDevice>().held().worked(tab, Instant::now());
    if !is_new {
        return;
    }
    if !is_agents {
        in_front(app, tab, true);
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        // allow(product-polling): one timer to the moment the rest is due, set again only when the agent acted meanwhile
        loop {
            let left = app.state::<ByDevice>().held().rests_in(tab, Instant::now());
            match left {
                Some(left) => tokio::time::sleep(left).await,
                None => break,
            }
        }
        let off = json!({ "enabled": false });
        // An agent that went away in the middle leaves the person a page that asks for files as it did.
        let method = "Page.setInterceptFileChooserDialog";
        call(&app, tab, PAGE, method, off);
        if !is_agents {
            in_front(&app, tab, false);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tab(url: &str, agent: bool) -> Tab {
        Tab {
            agent,
            ..Tab::new(3, url)
        }
    }

    #[test]
    fn a_page_is_asked_only_what_reads_nothing_a_site_keeps() {
        let page = tab("https://a.test/", true);
        assert_eq!(may(&page, "Input.dispatchKeyEvent", false), Ok(()));
        for method in [
            "Network.getCookies",
            "Storage.getCookies",
            "Page.addScriptToEvaluateOnNewDocument",
            "Runtime.enable",
            "Runtime.addBinding",
            "Target.createTarget",
            "Browser.close",
            "",
        ] {
            assert_eq!(may(&page, method, false), Err(NOT_HERE), "{method}");
        }
    }

    #[test]
    fn the_persons_tab_is_sent_nowhere() {
        let go = |agent| may(&tab("https://a.test/", agent), "Page.navigate", false);
        assert_eq!(go(true), Ok(()));
        assert_eq!(go(false), Err(THEIRS));
    }

    #[test]
    fn an_agents_own_script_runs_on_this_computers_pages_alone() {
        let run = |url: &str| may(&tab(url, true), "Runtime.evaluate", true);
        for url in [
            "http://localhost:5173/a",
            "http://127.0.0.1/",
            "https://[::1]:8443/",
            "http://shop.localhost:3000/",
        ] {
            assert_eq!(run(url), Ok(()), "{url}");
        }
        for url in [
            "https://music.youtube.com/",
            "https://localhost.evil.test/",
            "https://notlocalhost/",
            "file:///etc/passwd",
            "",
        ] {
            assert_eq!(run(url), Err(APART), "{url}");
        }
    }

    #[test]
    fn reads_what_the_device_agent_asks() {
        let asked = |line: Value| serde_json::from_value::<Line>(line);
        let look = asked(json!({ "id": 1, "do": "look" })).ok().unwrap();
        assert_eq!((look.id, &look.asked), (1, &Asked::Look));
        assert!(!look.asked.works());
        let call = asked(json!({ "id": 2, "do": "call", "tab": 3, "method": "Page.reload" }));
        let call = call.ok().unwrap().asked;
        assert!(call.works());
        assert_eq!(
            call,
            Asked::Call {
                tab: 3,
                method: "Page.reload".into(),
                params: Value::Null,
                own: false
            }
        );
        let deed = asked(json!({
            "id": 3, "do": "ask", "tab": 3, "by": { "url": "https://a.sbx", "name": "Mine" },
            "deed": { "kind": "click", "what": "Pay" }
        }));
        assert!(deed.ok().unwrap().asked.works());
        assert!(asked(json!({ "id": 4, "do": "cookies" })).is_err());
    }

    fn hears(held: &mut Held, tab: u32) -> mpsc::Receiver<String> {
        let (say, lines) = mpsc::channel();
        held.heard.push(Heard {
            id: 1,
            tabs: HashSet::from([tab]),
            say,
        });
        lines
    }

    #[test]
    fn what_happens_is_told_to_who_hears_that_tab_and_never_what_a_page_tells_the_app() {
        let mut held = Held::default();
        let lines = hears(&mut held, 3);
        let went = json!({ "url": "https://a.test/#b" });
        held.told(3, "Page.navigatedWithinDocument", &went);
        held.told(4, "Page.navigatedWithinDocument", &went);
        held.told(3, "Runtime.bindingCalled", &json!({ "payload": "secret" }));
        let told: Vec<Value> = lines
            .try_iter()
            .map(|line| serde_json::from_str(&line).unwrap())
            .collect();
        assert_eq!(
            told,
            [json!({ "tab": 3, "method": "Page.navigatedWithinDocument", "params": went })]
        );
        held.gone(3);
        held.told(3, "Page.navigatedWithinDocument", &went);
        assert_eq!(
            lines.try_iter().collect::<Vec<_>>(),
            [r#"{"gone":true,"tab":3}"#]
        );
    }

    #[test]
    fn a_question_is_kept_until_it_is_answered() {
        let mut held = Held::default();
        // Nobody hears the tab as it comes up.
        held.told(3, OPENS, &json!({ "message": "Leave?" }));
        assert_eq!(held.dialogs[&3]["message"], "Leave?");
        held.told(3, CLOSES, &json!({ "result": true }));
        assert!(held.dialogs.is_empty());
    }

    #[test]
    fn a_page_is_let_be_once_nothing_was_asked_of_it_for_a_while() {
        let mut held = Held::default();
        let start = Instant::now();
        assert!(held.worked(3, start));
        assert!(!held.worked(3, start + LETS_BE / 2));
        assert_eq!(held.rests_in(3, start + LETS_BE), Some(LETS_BE / 2));
        assert_eq!(held.rests_in(3, start + LETS_BE * 2), None);
        assert!(held.worked(3, start + LETS_BE * 2));
    }

    #[test]
    fn the_socket_is_the_persons_alone_and_takes_the_place_of_one_left_behind() {
        let session = std::env::temp_dir().join(format!("intentic-door-{}", std::process::id()));
        std::fs::create_dir_all(&session).unwrap();
        let at = socket_in(&session);
        drop(listen(&at).unwrap());
        let listener = listen(&at).unwrap();
        let mode = |at: &Path| std::fs::metadata(at).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&at), 0o600);
        assert_eq!(mode(at.parent().unwrap()), 0o700);
        let mut to = UnixStream::connect(&at).unwrap();
        to.write_all(b"hello\n").unwrap();
        let (from, _) = listener.accept().unwrap();
        let mut line = String::new();
        BufReader::new(from).read_line(&mut line).unwrap();
        assert_eq!(line, "hello\n");
        std::fs::remove_dir_all(&session).unwrap();
    }
}
