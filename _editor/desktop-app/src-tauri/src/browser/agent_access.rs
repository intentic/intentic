//! AGENTS IN THIS BROWSER: the one door they come in by. An agent that runs on this
//! computer runs in the file server (`_devices/local-files`), which asks here over its control channel (sidecar.rs, the
//! verb `browser`): what is open, a page opened, a script run in one, its picture.
//!
//! The person allows a SITE, by its origin, for reading or for reading and acting. What they allowed for good is kept
//! here, beside the browser's own files, and their Pause stops everything at once. What they allowed for one call or one
//! conversation is the file server's to remember, which is why every script names the site it was allowed on: a page that
//! has moved to another one since runs nothing.
//!
//! A site is that with one account: where the person is signed in to it with another as well (accounts.rs), that is another
//! site here, asked about by the account's name. An agent sees which one a tab is of, opens its own as the person usually
//! is, and has no script of its own run anywhere else.
//!
//! The agents of a sandbox this browser is paired with (sandboxes.rs) come in by the same door, for the file server holds
//! their connection. Their conversation is not on this computer, so they are asked about here, in the browser (asking.rs),
//! and every yes of theirs is one of these, kept for good.
//!
//! An agent opens tabs of its own and leaves the person's where they are: it may work in one of theirs on a site they
//! allowed, and never sends it elsewhere or closes it. Nothing it does takes the keyboard or changes the tab in front,
//! but for a sign-in the person just agreed to borrow, whose next step is theirs (send.rs). A private
//! window is not there for it at all.

use super::activity::Done;
use super::address::origin;
use super::asking::{self, Question};
use super::sandboxes::{self, Paired};
use super::scripts::{self, Written};
use super::tabs::Tab;
use super::view::{self, View};
use super::{
    accounts, address, changed, do_act, draw, history, pages, save_soon, send, Act, Browser,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::{AppHandle, Manager, Url};

pub const EVENT: &str = "browser://agents";

/// How long a page may take to load before it is answered for as it stands.
const LOADS: Duration = Duration::from_secs(20);

/// How long what was just done to a page is given to start a load.
const STARTS: Duration = Duration::from_millis(400);

/// How long a script may take. The longest the file server sends waits half a minute for a text to show.
const RUNS: Duration = Duration::from_secs(45);

const GONE: &str = "That tab is closed. List the tabs again.";
pub const PAUSED: &str =
    "Its owner paused agents in this browser. Nothing works there until they resume them.";
pub(super) const OWN: &str = "Intentic's own pages are never a page to work on here.";

/// Said where neither This computer nor a browser window is there to hold a tab.
const SHUT: &str =
    "The Intentic app's browser is not open on the person's computer. Ask them to open it.";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Read,
    Act,
}

/// What the person allowed for good.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Allowed {
    paused: bool,
    /// By origin, `https://github.com`, or by that and an account (accounts.rs `site`).
    sites: BTreeMap<String, Mode>,
    /// Said to be off, by the same names, rather than never decided: this computer's own agents, who need no yes for each
    /// site (engine/by_device.rs), are kept from these.
    off: BTreeSet<String>,
}

impl Allowed {
    /// What is in `file`. One that cannot be read allows nothing: asked again is the safe way to be wrong.
    pub fn load(file: &Path) -> Self {
        super::history::read(file).unwrap_or_default()
    }

    pub fn paused(&self) -> bool {
        self.paused
    }

    pub fn mode(&self, site: &str) -> Option<Mode> {
        self.sites.get(site).copied()
    }

    pub(super) fn is_off(&self, site: &str) -> bool {
        self.off.contains(site)
    }

    fn set(&mut self, site: &str, mode: Option<Mode>) -> Result<(), String> {
        let (site, account) = accounts::parts(site);
        let site = origin(site).ok_or("That is not a web page.")?;
        if mode.is_some() && own(&site) {
            return Err(OWN.to_string());
        }
        let site = accounts::site(&site, account);
        match mode {
            Some(mode) => {
                self.off.remove(&site);
                self.sites.insert(site, mode);
            }
            None => {
                self.sites.remove(&site);
                self.off.insert(site);
            }
        }
        Ok(())
    }
}

/// compat(os<2026.12.31.1941): before this computer's own agents worked here, a site turned off was only no longer allowed, and
/// the file does not say which those were. So where somebody had chosen anything, agents are paused once, until they say
/// otherwise next to the list of what is allowed.
pub(super) fn pause_what_was_not_said(app: &AppHandle) {
    let file = file_of(&app.state::<Browser>());
    if history::read::<Value>(&file).is_some_and(|kept| lacks_off(&kept)) {
        if let Err(error) = change(app, |allowed| {
            allowed.paused = true;
            Ok(())
        }) {
            eprintln!("intentic: agents in the browser could not be paused: {error}");
        }
    }
}

/// Whether what was allowed was written down before a site could be said to be off. Pure.
fn lacks_off(kept: &Value) -> bool {
    kept.is_object() && kept.get("off").is_none()
}

/// Everything allowed in account `id`, which was taken away, is allowed no longer.
pub fn forget(app: &AppHandle, id: u32) -> Result<(), String> {
    change(app, |allowed| {
        let is_its = |site: &str| accounts::parts(site).1 == Some(id);
        allowed.sites.retain(|site, _| !is_its(site));
        allowed.off.retain(|site| !is_its(site));
        Ok(())
    })
}

/// The site tab `tab` is on, as it is allowed.
pub(super) fn site_of(tab: &Tab) -> Option<String> {
    origin(&tab.url).map(|site| accounts::site(&site, tab.account))
}

/// Whether a site is Intentic's own: a workspace is worked in by its own agents, and a page signed in to one could
/// answer for the person what its agents ask them. Pure.
fn own(site: &str) -> bool {
    Url::parse(site)
        .ok()
        .and_then(|url| url.host_str().map(str::to_string))
        .is_some_and(|host| host == "intentic.dev" || host.ends_with(".intentic.dev"))
}

/// The same, of any page of Intentic's this browser knows: its own, and those of the sandboxes it is paired with.
pub(super) fn never(app: &AppHandle, site: &str) -> bool {
    own(site) || sandboxes::origins(app).iter().any(|theirs| theirs == site)
}

fn file_of(browser: &Browser) -> PathBuf {
    browser.folder.join("agents.json")
}

pub fn allowed(app: &AppHandle) -> Allowed {
    app.state::<Browser>().agents().clone()
}

/// All the Agents card shows: what is allowed, the sandboxes, what their agents ask now, the scripts installed from them,
/// and what every agent did here.
#[derive(Debug, Clone, Serialize)]
pub struct Shown {
    #[serde(flatten)]
    allowed: Allowed,
    /// Whether this computer's own agents work here too, on any site not said to be off.
    device: bool,
    sandboxes: Vec<sandboxes::Shown>,
    asks: Vec<asking::Ask>,
    scripts: Vec<scripts::Shown>,
    activity: Vec<Done>,
}

pub fn shown(app: &AppHandle) -> Shown {
    Shown {
        allowed: Allowed {
            sites: sites_said(app),
            off: off_said(app),
            ..allowed(app)
        },
        device: crate::machine::kiosk(),
        sandboxes: sandboxes::shown(app),
        asks: asking::shown(app),
        scripts: scripts::shown(app),
        activity: app.state::<Browser>().activity().shown(),
    }
}

/// What is allowed, by what each site is called to whoever reads it.
fn sites_said(app: &AppHandle) -> BTreeMap<String, Mode> {
    let sites = allowed(app).sites.into_iter();
    sites
        .map(|(site, mode)| (accounts::said(app, &site), mode))
        .collect()
}

fn off_said(app: &AppHandle) -> BTreeSet<String> {
    let off = allowed(app).off.into_iter();
    off.map(|site| accounts::said(app, &site)).collect()
}

/// The card as it stands now, to every page that draws the browser.
pub fn tell(app: &AppHandle) {
    let now = shown(app);
    let labels: Vec<String> = app.state::<Browser>().hosts().keys().cloned().collect();
    for label in labels {
        view::say(app, &label, EVENT, &now);
    }
}

/// Changes what is allowed, on disk before it is told to the pages that show it, and to the sandboxes.
pub fn change(
    app: &AppHandle,
    make: impl FnOnce(&mut Allowed) -> Result<(), String>,
) -> Result<(), String> {
    let browser = app.state::<Browser>();
    let now = {
        let mut held = browser.agents();
        let mut next = held.clone();
        make(&mut next)?;
        let bytes = serde_json::to_vec(&next).map_err(|error| error.to_string())?;
        history::save(&file_of(&browser), &bytes)
            .map_err(|error| format!("That could not be saved: {error}"))?;
        *held = next.clone();
        next
    };
    if now.paused {
        asking::paused(app);
    }
    asking::allowed_now(app, &now.sites);
    tell(app);
    sandboxes::tell_changed(app);
    Ok(())
}

pub fn set(app: &AppHandle, site: &str, mode: Option<Mode>) -> Result<(), String> {
    if mode.is_some() && origin(site).is_some_and(|site| never(app, &site)) {
        return Err(OWN.to_string());
    }
    change(app, |allowed| allowed.set(site, mode))
}

pub fn pause(app: &AppHandle, paused: bool) -> Result<(), String> {
    change(app, |allowed| {
        allowed.paused = paused;
        Ok(())
    })
}

/// What the file server asks (`_devices/host-agents`, browser/app.ts).
#[derive(Debug, Deserialize, PartialEq)]
#[serde(tag = "do", rename_all = "camelCase")]
enum Asked {
    /// What is open, and what is allowed.
    Look,
    /// A tab of the agent's own, in the window that shows `folder`. A sandbox's agent works in no folder of this computer.
    Open {
        folder: Option<String>,
        url: String,
    },
    /// Another page in a tab an agent opened.
    Go {
        tab: u32,
        url: String,
    },
    /// The tab once what was just done to it has loaded.
    Settle {
        tab: u32,
    },
    /// The value of the expression `script` in a page standing on the site `on`.
    Run {
        tab: u32,
        on: String,
        script: String,
    },
    Picture {
        tab: u32,
        on: String,
    },
    Close {
        tab: u32,
    },
    /// The person's own yes in the chat, kept for good.
    Allow {
        site: String,
        mode: Mode,
    },
    /// May the agents of `sandbox` work on `site`, signed in with the person's `account` of that name? Asked of them, here.
    AskSite {
        sandbox: String,
        site: String,
        why: String,
        #[serde(default)]
        account: Option<String>,
    },
    /// One action of theirs on a site already allowed, asked for this once. `about` is the page's address.
    AskDeed {
        sandbox: String,
        site: String,
        about: String,
        deed: asking::Deed,
    },
    /// The site's sign-in handed to an account of `sandbox`, on a yes of its own.
    ConnectSite {
        sandbox: String,
        tab: u32,
        on: String,
        account: String,
    },
    /// The reverse: the account's sign-in for that site lent to this browser, on a yes of its own.
    LendSite {
        sandbox: String,
        tab: u32,
        on: String,
        account: String,
    },
    /// The scripts installed here, and those `sandbox` waits for an answer about.
    Scripts {
        sandbox: String,
    },
    /// A script to install, or to put in the place of `replaces`: asked of the person, whose own press does either.
    AskScript {
        sandbox: String,
        script: Written,
        replaces: Option<String>,
    },
    /// What a sandbox's agent does with a script of its own.
    TurnScript {
        sandbox: String,
        id: String,
        on: bool,
    },
    RemoveScript {
        sandbox: String,
        id: String,
    },
    ScriptLog {
        sandbox: String,
        id: String,
        clear: bool,
    },
    /// Runs `sources` one after another on a page standing on `on`: what the last of them, an expression, came to.
    TryScript {
        sandbox: String,
        tab: u32,
        on: String,
        sources: Vec<String>,
    },
    /// What an agent's call was, now that it ended: a sandbox's, or one of this computer's by its name.
    Did {
        sandbox: Option<String>,
        by: Option<String>,
        tool: String,
        what: Option<String>,
        site: Option<String>,
        ok: bool,
    },
    /// A sandbox's code was redeemed, or was not.
    Paired(Paired),
    NotPaired {
        url: String,
        why: String,
    },
    /// The sandbox let go of this browser.
    Unpaired {
        url: String,
    },
    /// How the connection to it stands, and its name once it has said it.
    Link {
        url: String,
        state: LinkState,
        name: Option<String>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum LinkState {
    Open,
    Connecting,
}

impl Asked {
    /// Whether an agent's work asks it, which Pause stops: the rest is what is so, and what the connections report.
    fn works(&self) -> bool {
        !matches!(
            self,
            Asked::Look
                | Asked::Scripts { .. }
                | Asked::ScriptLog { .. }
                | Asked::Did { .. }
                | Asked::Paired(_)
                | Asked::NotPaired { .. }
                | Asked::Unpaired { .. }
                | Asked::Link { .. }
        )
    }
}

/// Answers one ask, on a thread that may wait.
pub fn answer(app: &AppHandle, body: Value) -> Result<Value, String> {
    let asked: Asked = serde_json::from_value(body)
        .map_err(|error| format!("The Intentic app's browser can't do that: {error}"))?;
    let works = asked.works();
    let stopped = || works && allowed(app).paused;
    if stopped() {
        return Err(PAUSED.to_string());
    }
    let answer = tauri::async_runtime::block_on(carry_out(app, asked));
    // Paused while it ran: what it read stays here.
    if stopped() {
        return Err(PAUSED.to_string());
    }
    answer
}

async fn carry_out(app: &AppHandle, asked: Asked) -> Result<Value, String> {
    match asked {
        Asked::Look => Ok(look(app)),
        Asked::Open { folder, url } => {
            let tab = open(app, folder.as_deref().map(Path::new), &page_at(app, &url)?)?;
            settled(app, tab).await.map(|tab| said(app, &tab))
        }
        Asked::Go { tab, url } => {
            let url = page_at(app, &url)?;
            let (label, held) = tab_of(app, tab)?;
            if !held.agent {
                return Err("That tab is the person's own, and stays on its page: open the address in a tab of your own.".into());
            }
            // One a page opened: what may be opened as the person usually is was not asked about with another account.
            if held.account.is_some() {
                return Err("That tab is signed in with another account of theirs, and stays on its page: open the address in a new tab.".into());
            }
            do_act(
                app,
                &label,
                Act::Navigate {
                    id: tab,
                    url: url.to_string(),
                },
            );
            // The person typed nothing.
            app.state::<Browser>()
                .with_host_of(tab, |_, host| host.typed.remove(&tab));
            settled(app, tab).await.map(|tab| said(app, &tab))
        }
        Asked::Settle { tab } => {
            started(app, tab).await?;
            settled(app, tab).await.map(|tab| said(app, &tab))
        }
        Asked::Run { tab, on, script } => run(app, tab, &on, &script).await,
        Asked::Picture { tab, on } => picture(app, tab, &on).await,
        Asked::Close { tab } => {
            let (label, held) = tab_of(app, tab)?;
            if !held.agent {
                return Err("That tab is the person's own: leave it open.".into());
            }
            do_act(app, &label, Act::Close { id: tab });
            Ok(Value::Null)
        }
        Asked::Allow { site, mode } => set(app, &site, Some(mode)).map(|()| Value::Null),
        Asked::AskSite {
            sandbox,
            site,
            why,
            account,
        } => {
            let sandbox = sandboxes::find(app, &sandbox)?;
            let site = page_at(app, &site)?.origin().ascii_serialization();
            let account = match account {
                Some(name) => Some(account_named(app, &name)?),
                None => None,
            };
            let site = accounts::site(&site, account);
            let answer = asking::site(app, &sandbox, site, why).await?;
            Ok(json!({ "answer": answer }))
        }
        Asked::AskDeed {
            sandbox,
            site,
            about,
            deed,
        } => {
            let sandbox = sandboxes::find(app, &sandbox)?;
            let site = accounts::plain(&site);
            let answer = asking::once(app, &sandbox, Question::Deed { site, about, deed }).await?;
            Ok(json!({ "answer": answer }))
        }
        Asked::ConnectSite {
            sandbox,
            tab,
            on,
            account,
        } => {
            let sandbox = sandboxes::find(app, &sandbox)?;
            let on = accounts::plain(&on);
            let message = send::hand_over(app, &sandbox, tab, on, account).await?;
            Ok(json!({ "message": message }))
        }
        Asked::LendSite {
            sandbox,
            tab,
            on,
            account,
        } => {
            let sandbox = sandboxes::find(app, &sandbox)?;
            let on = accounts::plain(&on);
            let message = send::borrow(app, &sandbox, tab, on, account).await?;
            Ok(json!({ "message": message }))
        }
        Asked::Scripts { sandbox } => {
            let sandbox = sandboxes::find(app, &sandbox)?.url;
            let waiting = asking::scripts_waiting(app, &sandbox);
            Ok(json!({ "scripts": scripts::told(app, &sandbox), "waiting": waiting }))
        }
        Asked::AskScript {
            sandbox,
            script,
            replaces,
        } => {
            let sandbox = sandboxes::find(app, &sandbox)?;
            if !script.sound() || script.about.sites.iter().any(|site| never(app, site)) {
                return Err("That script cannot be installed here.".into());
            }
            let replaces = replaces
                .map(|id| scripts::own(app, &sandbox.url, &id))
                .transpose()?;
            let answer = asking::script(app, &sandbox, script, replaces).await?;
            Ok(json!({ "answer": answer }))
        }
        Asked::TurnScript { sandbox, id, on } => {
            let id = scripts::own(app, &sandboxes::find(app, &sandbox)?.url, &id)?;
            scripts::turn(app, &id, on, scripts::By::Agent).map(|()| Value::Null)
        }
        Asked::RemoveScript { sandbox, id } => {
            let id = scripts::own(app, &sandboxes::find(app, &sandbox)?.url, &id)?;
            scripts::remove(app, &id).map(|()| Value::Null)
        }
        Asked::ScriptLog { sandbox, id, clear } => {
            let id = scripts::own(app, &sandboxes::find(app, &sandbox)?.url, &id)?;
            Ok(scripts::log(app, &id, clear))
        }
        Asked::TryScript {
            sandbox,
            tab,
            on,
            sources,
        } => {
            let sandbox = sandboxes::find(app, &sandbox)?;
            try_script(app, &sandbox, tab, &on, sources).await
        }
        Asked::Did {
            sandbox,
            by,
            tool,
            what,
            site,
            ok,
        } => {
            // One let go of while its last call ran is not on the card any more, and neither is that call.
            let by = match sandbox {
                Some(url) => sandboxes::find(app, &url).map(|sandbox| sandbox.called()),
                None => by.ok_or_else(|| "Nobody said whose call that was.".to_string()),
            }?;
            did(app, by, tool, what, site, ok);
            Ok(Value::Null)
        }
        Asked::Paired(enrolled) => sandboxes::paired(app, enrolled).map(|()| Value::Null),
        Asked::NotPaired { url, why } => {
            sandboxes::not_paired(app, &url, &why);
            Ok(Value::Null)
        }
        Asked::Unpaired { url } => sandboxes::forget(app, &url).map(|()| Value::Null),
        Asked::Link { url, state, name } => {
            sandboxes::link(app, &url, state == LinkState::Open, name).map(|()| Value::Null)
        }
    }
}

/// A call of an agent's, on the card's list.
pub(super) fn did(
    app: &AppHandle,
    by: String,
    tool: String,
    what: Option<String>,
    site: Option<String>,
    ok: bool,
) {
    let done = Done::new(super::now(), by, tool, what, site, ok);
    app.state::<Browser>().activity().add(done);
    save_soon(app);
    tell(app);
}

pub(super) fn page_at(app: &AppHandle, address: &str) -> Result<Url, String> {
    let url = address::web(address)
        .ok_or_else(|| format!("“{address}” is not the address of a web page."))?;
    if never(app, &url.origin().ascii_serialization()) {
        return Err(OWN.to_string());
    }
    Ok(url)
}

/// The account the person calls `name`.
fn account_named(app: &AppHandle, name: &str) -> Result<u32, String> {
    let id = app.state::<Browser>().accounts().named(name);
    id.ok_or_else(|| format!("The person has no account called “{name}” in this browser."))
}

fn said(app: &AppHandle, tab: &Tab) -> Value {
    let account = tab
        .account
        .and_then(|id| Some(app.state::<Browser>().accounts().get(id)?.name.clone()));
    json!({
        "id": tab.id,
        "url": tab.url,
        // None for a page no agent may work on.
        "site": origin(&tab.url)
            .filter(|site| !never(app, site))
            .map(|site| accounts::said(app, &accounts::site(&site, tab.account))),
        "account": account,
        "title": tab.title,
        "loading": tab.loading,
        "crashed": tab.crashed,
        "agent": tab.agent,
    })
}

pub(super) fn look(app: &AppHandle) -> Value {
    let browser = app.state::<Browser>();
    let tabs: Vec<Value> = {
        let hosts = browser.hosts();
        let mut hosts: Vec<_> = hosts.iter().collect();
        hosts.sort_by_key(|(label, _)| (label.len(), label.as_str()));
        hosts
            .iter()
            .filter(|(_, host)| host.private.is_none())
            .flat_map(|(_, host)| {
                let front = host.front();
                host.tabs
                    .list()
                    .iter()
                    // Never a page of a sandbox's own (tabs.rs `Tab::drawn`): what is done there is the person's. And what
                    // is on this computer's disk is no agent's to know of, by its name either.
                    .filter(|tab| address::page(&tab.url).is_some() && tab.drawn.is_none())
                    .map(move |tab| {
                        let mut tab_said = said(app, tab);
                        tab_said["front"] = json!(front.contains(&tab.id));
                        tab_said
                    })
            })
            .collect()
    };
    json!({ "paused": allowed(app).paused, "sites": sites_said(app), "tabs": tabs })
}

pub(super) fn tab_of(app: &AppHandle, tab: u32) -> Result<(String, Tab), String> {
    app.state::<Browser>()
        .with_host_of(tab, |label, host| {
            // A private window's are nobody's but the person's, and so is a file, and a sandbox's own page.
            let tab = host.tabs.get(tab).filter(|tab| {
                host.private.is_none() && tab.drawn.is_none() && address::file(&tab.url).is_none()
            })?;
            Some((label.to_string(), tab.clone()))
        })
        .flatten()
        .ok_or_else(|| GONE.to_string())
}

/// The window an agent opens its tabs in: the one that shows the `folder` it works in, This computer's own, or the
/// browser's newest.
fn window_for(app: &AppHandle, folder: Option<&Path>) -> Option<View> {
    let pages = app.webviews();
    let mut on_folder: Vec<&String> = pages
        .keys()
        .filter(|label| crate::windows::is_local_window(label))
        .filter(|label| {
            folder.is_some_and(|folder| {
                crate::local::folder_of(app, label).is_some_and(|held| held == folder)
            })
        })
        .collect();
    on_folder.sort_by_key(|label| (label.len(), label.as_str()));
    on_folder
        .first()
        .and_then(|label| pages.get(*label))
        .or_else(|| pages.get(crate::windows::HOME))
        .cloned()
        .map(View::from)
        .or_else(|| view::of(app, &asking::newest_window(app)?))
}

pub(super) fn open(app: &AppHandle, folder: Option<&Path>, url: &Url) -> Result<u32, String> {
    let window = window_for(app, folder).ok_or(SHUT)?;
    super::hold(app, &window);
    let browser = app.state::<Browser>();
    let tab = Tab {
        agent: true,
        ..Tab::new(browser.id(), url.as_str())
    };
    let id = tab.id;
    if let Some(host) = browser.hosts().get_mut(window.label()) {
        host.tabs.open_behind(tab);
    }
    changed(app, window.label());
    Ok(id)
}

/// The tab as it stands once its page is done loading, or once it has had long enough to.
async fn settled(app: &AppHandle, tab: u32) -> Result<Tab, String> {
    let mut heard = app.state::<Browser>().heard.subscribe();
    let done = async {
        loop {
            let (_, held) = tab_of(app, tab)?;
            if !held.loading || heard.changed().await.is_err() {
                return Ok(held);
            }
        }
    };
    match tokio::time::timeout(LOADS, done).await {
        Ok(done) => done,
        Err(_) => tab_of(app, tab).map(|(_, held)| held),
    }
}

/// Waits a moment for `tab` to start going somewhere.
async fn started(app: &AppHandle, tab: u32) -> Result<(), String> {
    let mut heard = app.state::<Browser>().heard.subscribe();
    let (_, before) = tab_of(app, tab)?;
    let moving = async {
        while let Ok((_, held)) = tab_of(app, tab) {
            if held.loading || held.url != before.url || heard.changed().await.is_err() {
                return;
            }
        }
    };
    let _ = tokio::time::timeout(STARTS, moving).await;
    Ok(())
}

/// The page of a tab, made where the tab was brought back and never looked at, and the tab as it stands then.
pub(super) async fn page_of(app: &AppHandle, tab: u32) -> Result<(View, Tab), String> {
    let (label, held) = tab_of(app, tab)?;
    if held.crashed {
        return Err("That page crashed. Open its address again.".into());
    }
    if held.asleep && view::of(app, &pages::label(tab)).is_none() {
        app.state::<Browser>().with_host_of(tab, |_, host| {
            if let Some(tab) = host.tabs.get_mut(tab) {
                (tab.asleep, tab.loading) = (false, true);
            }
        });
        draw(app, &label);
        settled(app, tab).await?;
    }
    app.state::<Browser>().stands().used(tab);
    let (_, held) = tab_of(app, tab)?;
    if origin(&held.url).is_some_and(|site| never(app, &site)) {
        return Err(OWN.to_string());
    }
    let page = made(app, tab)
        .await
        .ok_or("That page is not open yet. Try again in a moment.")?;
    Ok((page, held))
}

/// The page of `tab`, which one just opened has a moment later.
async fn made(app: &AppHandle, tab: u32) -> Option<View> {
    let mut heard = app.state::<Browser>().heard.subscribe();
    let made = async {
        loop {
            if let Some(page) = view::of(app, &pages::label(tab)) {
                return Some(page);
            }
            heard.changed().await.ok()?;
        }
    };
    tokio::time::timeout(LOADS, made).await.ok().flatten()
}

/// The same of a tab standing on the site `on`, as it is allowed.
pub(super) async fn page_on(app: &AppHandle, tab: u32, on: &str) -> Result<View, String> {
    let (page, held) = page_of(app, tab).await?;
    if site_of(&held).as_deref() != Some(on) {
        return Err(MOVED.to_string());
    }
    Ok(page)
}

/// Said by the file server's own name for it too, which asks about the site it is on now (`browser-door.ts`).
const MOVED: &str = "The page has moved to another site.";

/// `script`, an expression, as the body of a function that answers with JSON: its value, what it threw, or that the page
/// stands on another site than `on`. Asked of the page itself as well as of the tab: a page can leave between the two.
/// Pure.
fn guarded(on: &str, script: &str) -> String {
    format!(
        "if (location.origin !== {}) return JSON.stringify({{ moved: true }});\n\
         try {{ const value = await ({script}); return JSON.stringify({{ value: value ?? null }}); }}\n\
         catch (error) {{ return JSON.stringify({{ error: String(error?.message ?? error) }}); }}",
        json!(on)
    )
}

#[derive(Deserialize)]
struct Ran {
    #[serde(default)]
    value: Value,
    error: Option<String>,
    #[serde(default)]
    moved: bool,
}

fn ran(answer: &str) -> Result<Value, String> {
    match serde_json::from_str::<Ran>(answer) {
        Ok(Ran { moved: true, .. }) => Err(MOVED.to_string()),
        Ok(Ran {
            error: Some(error), ..
        }) => Err(error),
        Ok(Ran { value, .. }) => Ok(value),
        Err(error) => Err(format!("The page gave no answer: {error}")),
    }
}

async fn run(app: &AppHandle, tab: u32, on: &str, script: &str) -> Result<Value, String> {
    let page = page_on(app, tab, &accounts::plain(on)).await?;
    let (say, heard) = tokio::sync::oneshot::channel();
    pages::run(&page, guarded(accounts::parts(on).0, script), say);
    value_of(heard).await
}

/// Runs a script a sandbox's agent is writing (scripts.rs), once, on a site allowed to be acted on.
async fn try_script(
    app: &AppHandle,
    sandbox: &Paired,
    tab: u32,
    on: &str,
    mut sources: Vec<String>,
) -> Result<Value, String> {
    if accounts::parts(on).1.is_some() {
        return Err("That tab is signed in with another account of the person's, where no script runs. Try it in a tab of your own.".into());
    }
    if allowed(app).mode(on) != Some(Mode::Act) {
        return Err("A script runs only on a site you may click and type on.".into());
    }
    let last = sources.pop().ok_or("There is no script to run.")?;
    let page = page_on(app, tab, on).await?;
    let (say, heard) = tokio::sync::oneshot::channel();
    scripts::try_in(&page, sandbox, on, sources, (guarded(on, &last), say));
    value_of(heard).await
}

/// What a page answered, once it did.
async fn value_of(
    heard: tokio::sync::oneshot::Receiver<Result<String, String>>,
) -> Result<Value, String> {
    match tokio::time::timeout(RUNS, heard).await {
        Ok(Ok(answer)) => ran(&answer?),
        Ok(Err(_)) => Err("The page went away before it answered.".into()),
        Err(_) => Err("The page did not answer.".into()),
    }
}

async fn picture(app: &AppHandle, tab: u32, on: &str) -> Result<Value, String> {
    let shown = app
        .state::<Browser>()
        .with_host_of(tab, |_, host| host.stage.shows(tab))
        .ok_or(GONE)?;
    if !shown {
        return Err("Only the page in front on the person's screen has a picture, and that tab is behind another. Take a snapshot or read it instead.".into());
    }
    let page = page_on(app, tab, &accounts::plain(on)).await?;
    let bytes = tokio::time::timeout(LOADS, pages::picture(&page))
        .await
        .ok()
        .flatten()
        .ok_or("The page gave no picture. Take a snapshot or read it instead.")?;
    use base64::Engine;
    Ok(json!({ "jpeg": base64::engine::general_purpose::STANDARD.encode(bytes) }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_site_is_allowed_by_its_origin_alone() {
        let mut allowed = Allowed::default();
        allowed
            .set("https://github.com/intentic/x?y#z", Some(Mode::Read))
            .unwrap();
        assert_eq!(allowed.sites.get("https://github.com"), Some(&Mode::Read));
        assert_eq!(allowed.sites.get("http://github.com"), None);
        assert_eq!(allowed.sites.get("https://gist.github.com"), None);
        allowed
            .set("http://localhost:5173/a", Some(Mode::Act))
            .unwrap();
        assert_eq!(allowed.sites.get("http://localhost:5173"), Some(&Mode::Act));
        allowed.set("https://github.com/", None).unwrap();
        assert_eq!(allowed.sites.len(), 1);
    }

    #[test]
    fn a_site_is_off_once_said_to_be_until_it_is_allowed_again() {
        let mut allowed = Allowed::default();
        assert!(!allowed.is_off("https://a.test"));
        allowed.set("https://a.test/inbox", None).unwrap();
        assert!(allowed.is_off("https://a.test"));
        // In the account it was said of, and no other.
        assert!(!allowed.is_off(&accounts::site("https://a.test", Some(3))));
        allowed.set("https://a.test", Some(Mode::Read)).unwrap();
        assert!(!allowed.is_off("https://a.test"));
    }

    #[test]
    fn what_was_kept_before_a_site_could_be_off_is_told_from_what_is_kept_now() {
        assert!(lacks_off(
            &json!({ "paused": false, "sites": { "https://a.test": "act" } })
        ));
        assert!(!lacks_off(
            &serde_json::to_value(Allowed::default()).unwrap()
        ));
        assert!(!lacks_off(&Value::Null));
    }

    #[test]
    fn a_site_allowed_in_one_account_is_allowed_in_no_other() {
        let mut allowed = Allowed::default();
        allowed.set("https://a.test", Some(Mode::Act)).unwrap();
        let mut tab = Tab::new(1, "https://a.test/inbox");
        let of = |allowed: &Allowed, tab: &Tab| allowed.mode(&site_of(tab).unwrap());
        assert_eq!(of(&allowed, &tab), Some(Mode::Act));
        tab.account = Some(3);
        assert_eq!(of(&allowed, &tab), None);
        // As whoever read it says it again, with the account's name behind it.
        allowed
            .set("https://a.test #3 Work", Some(Mode::Read))
            .unwrap();
        assert_eq!(of(&allowed, &tab), Some(Mode::Read));
        tab.account = Some(4);
        assert_eq!(of(&allowed, &tab), None);
        assert_eq!(allowed.mode("https://a.test"), Some(Mode::Act));
        allowed.set("https://a.test #3 Work", None).unwrap();
        assert_eq!(allowed.sites.len(), 1);
        assert!(allowed
            .set("https://intentic.dev #3 Work", Some(Mode::Read))
            .is_err());
    }

    #[test]
    fn intentics_own_pages_are_never_allowed() {
        let mut allowed = Allowed::default();
        for site in [
            "https://app.intentic.dev",
            "https://intentic.dev",
            "https://sandbox-1.sbx.intentic.dev/chat",
            "file:///etc/passwd",
            "http://tauri.localhost",
        ] {
            assert!(allowed.set(site, Some(Mode::Read)).is_err(), "{site}");
        }
        assert_eq!(allowed, Allowed::default());
        assert!(allowed
            .set("https://notintentic.dev", Some(Mode::Read))
            .is_ok());
    }

    #[test]
    fn what_was_allowed_reads_back_and_a_spoilt_file_allows_nothing() {
        let folder = std::env::temp_dir().join(format!("intentic-agents-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let file = folder.join("agents.json");
        let mut allowed = Allowed::default();
        allowed.set("https://a.test", Some(Mode::Act)).unwrap();
        allowed.paused = true;
        std::fs::write(&file, serde_json::to_vec(&allowed).unwrap()).unwrap();
        assert_eq!(Allowed::load(&file), allowed);
        std::fs::write(&file, r#"{"sites":{"https://a.test":"everything"}}"#).unwrap();
        assert_eq!(Allowed::load(&file), Allowed::default());
        std::fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn a_script_answers_with_its_value_what_it_threw_or_that_the_page_moved() {
        assert_eq!(ran(r#"{"value":{"a":1}}"#), Ok(json!({ "a": 1 })));
        assert_eq!(ran(r#"{"value":null}"#), Ok(Value::Null));
        assert_eq!(
            ran(r#"{"error":"no such button"}"#),
            Err("no such button".into())
        );
        assert_eq!(ran(r#"{"moved":true}"#), Err(MOVED.into()));
        assert!(ran("undefined").is_err());
        // A site's name reaches the page as a string, whatever is in it.
        assert!(
            guarded("https://a.test\"", "1").contains(r#"location.origin !== "https://a.test\"""#)
        );
    }

    #[test]
    fn reads_what_the_file_server_asks() {
        let asked = |body: Value| serde_json::from_value::<Asked>(body);
        assert_eq!(asked(json!({ "do": "look" })).unwrap(), Asked::Look);
        assert_eq!(
            asked(json!({ "do": "run", "tab": 3, "on": "https://a.test", "script": "1" })).unwrap(),
            Asked::Run {
                tab: 3,
                on: "https://a.test".into(),
                script: "1".into()
            }
        );
        assert_eq!(
            asked(json!({ "do": "allow", "site": "https://a.test", "mode": "act" })).unwrap(),
            Asked::Allow {
                site: "https://a.test".into(),
                mode: Mode::Act
            }
        );
        // A sandbox's agent names no folder of this computer.
        assert_eq!(
            asked(json!({ "do": "open", "url": "https://a.test/" })).unwrap(),
            Asked::Open {
                folder: None,
                url: "https://a.test/".into()
            }
        );
        // No verb answers with a site's cookies: they go from the app to the sandbox, on a yes of their own (send.rs).
        assert!(asked(json!({ "do": "cookies" })).is_err());
    }

    #[test]
    fn reads_what_a_sandboxs_connection_asks_and_says() {
        let asked = |body: Value| serde_json::from_value::<Asked>(body).unwrap();
        let deed = asked(json!({
            "do": "askDeed", "sandbox": "https://a.sbx", "site": "https://a.test", "about": "https://a.test/cart",
            "deed": { "kind": "click", "what": "Pay" }
        }));
        assert!(deed.works());
        let paired =
            asked(json!({ "do": "paired", "url": "https://a.sbx", "token": "t", "name": "Mine" }));
        assert!(!paired.works());
        assert_eq!(
            paired,
            Asked::Paired(Paired {
                url: "https://a.sbx".into(),
                token: "t".into(),
                name: Some("Mine".into()),
                id: None
            })
        );
        let script = json!({
            "name": "Sizes", "version": "1.0", "description": "", "matches": ["https://a.test/*"], "excludes": [],
            "sites": ["https://a.test"], "connects": [], "runAt": "document_idle", "source": "1", "hash": "abc"
        });
        let install =
            asked(json!({ "do": "askScript", "sandbox": "https://a.sbx", "script": script }));
        assert!(install.works());
        assert!(
            matches!(install, Asked::AskScript { script, replaces: None, .. } if script.sound())
        );
        for work in [
            json!({ "do": "lendSite", "sandbox": "https://a.sbx", "tab": 1, "on": "https://a.test", "account": "work" }),
            json!({ "do": "turnScript", "sandbox": "https://a.sbx", "id": "x", "on": false }),
            json!({ "do": "removeScript", "sandbox": "https://a.sbx", "id": "x" }),
            json!({ "do": "tryScript", "sandbox": "https://a.sbx", "tab": 1, "on": "https://a.test", "sources": ["1"] }),
        ] {
            assert!(asked(work).works());
        }
        // Paused, an agent still reads how its scripts stand, and the card still lists what it did.
        for told in [
            json!({ "do": "scripts", "sandbox": "https://a.sbx" }),
            json!({ "do": "scriptLog", "sandbox": "https://a.sbx", "id": "x", "clear": false }),
            json!({ "do": "did", "sandbox": "https://a.sbx", "tool": "click", "what": "Star", "ok": true }),
            json!({ "do": "did", "by": "Codex", "tool": "read", "site": "https://a.test", "ok": false }),
        ] {
            assert!(!asked(told).works());
        }
        // A connection keeps reporting how it stands while agents are paused.
        for told in [
            json!({ "do": "link", "url": "https://a.sbx", "state": "connecting" }),
            json!({ "do": "notPaired", "url": "https://a.sbx", "why": "expired" }),
            json!({ "do": "unpaired", "url": "https://a.sbx" }),
        ] {
            assert!(!asked(told).works());
        }
    }
}
