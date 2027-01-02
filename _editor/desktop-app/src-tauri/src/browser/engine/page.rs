//! A PAGE OF THE WEB'S, A SANDBOX'S, OR ONE ON A FILE OF THIS COMPUTER, IN THE ENGINE. It is made on nothing, handed what its documents are to begin with (the
//! looks, what a filter list has run, the app's words to the editor), and sent on its way once that is there: a page told
//! anything new while it is on its way hears it only when it has arrived. What the engine says of it goes where the
//! system's engines' words go (browser.rs `hear`).

use super::super::drops::{self, Onto};
use super::super::menu::{self, Does};
use super::super::permissions::{self, Permission};
use super::super::{
    accounts, address, blocker, documents, downloads, editor, find, keys, looks, pages, passwords,
    printing, room, scripts,
};
use super::super::{act_on, Act, Browser, Word as Said};
use super::protocol::{bind, call, document, say, world, PAGE};
use super::{
    answer, answer_with, by_device, dangers, fetches, moved, notified, playing, prints, protected,
    protocol, send, sharing, sheets, shown, tells, window, with_page,
};
use crate::setup_link::Source;
use crate::state::AppState;
use crate::windows::scripts::PageIn;
use crate::windows::{hosted, local_pages};
use intentic_browser_wire as wire;
use intentic_browser_wire::{Order, Profile, Reply, Word};
use serde_json::{json, Value};
use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, LogicalSize, Manager, Url};
use tokio::sync::oneshot;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// A tab's.
    Web { private: bool },
    /// The person's sandboxes' (editor.rs).
    Editor,
    /// The app's own, on a file or a folder (documents.rs).
    File { private: bool },
}

/// Where the app's own pages are, and the one of a tab on a file.
const OWN: &str = "tauri://localhost";
pub const FILES: &str = "tauri://localhost/files/local";

/// Hears a text a script says, or an address a page begins at.
type Hears = Arc<dyn Fn(String) + Send + Sync>;

/// What a filter list has run in one site's documents before anything of theirs.
struct Before {
    script: String,
    /// The engine's name for it, to take it back by, once it has said so.
    name: Option<String>,
}

/// Whether the engine's own page about a site that could not prove itself is what a tab stands on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Warns {
    No,
    /// It comes next.
    Next,
    Now,
}

pub struct Page {
    pub label: String,
    /// The window it is in.
    pub window: String,
    kind: Kind,
    /// Where it goes once it has what it is to begin with; none once it went.
    waits: Option<String>,
    /// Where it is.
    at: String,
    /// The engine has it. Until then what is said under its number is of the page before it.
    is_up: bool,
    /// Something was heard from what it shows.
    pub is_heard: bool,
    warns: Warns,
    /// How many times it was asked where it has been: only the last answer counts.
    lists: u32,
    pub next: i64,
    pub calls: HashMap<i64, oneshot::Sender<Result<Value, String>>>,
    /// Who waits to be told which sites tied their sign-in to a key: the engine says so once it is asked to, and answers
    /// the call itself with nothing.
    pub bound: Option<oneshot::Sender<Value>>,
    /// The looks' script as the engine calls it, in each session it was put in.
    looks: HashMap<String, Option<String>>,
    /// And the disguise.
    disguise: HashMap<String, Option<String>>,
    /// By the host name it is for.
    before: HashMap<String, Before>,
    /// What hears each user script, by the function it says it with.
    hears: HashMap<String, Hears>,
    began: Option<Hears>,
    /// What the menu that is up does, row by row, and what it was asked as.
    menu: Option<(u64, Vec<Does>)>,
    /// The window it has printed next lies on its side on the paper (prints.rs).
    pub prints_across: bool,
}

impl Page {
    pub fn is_editor(&self) -> bool {
        self.kind == Kind::Editor
    }

    /// Whether it is the app's own, and none of the web's.
    pub fn is_own(&self) -> bool {
        !matches!(self.kind, Kind::Web { .. })
    }
}

/// Where the engine's names for one of its scripts are kept, by session.
type Place = fn(&mut Page) -> &mut HashMap<String, Option<String>>;

/// How long what it is to begin with may take to be there: past it the page goes without.
const BEGINS_WITHIN: Duration = Duration::from_secs(2);

/// Keeps a page from being stopped behind others, as the engine does with those that have been there for long: none that
/// holds a lock is. A sandbox's may be sending a file, or say on the strip that an agent is done.
const NEVER_RESTS: &str =
    "navigator.locks?.request('intentic-open', { mode: 'shared' }, () => new Promise(() => {}));";

/// How many sites' scripts a page keeps; with one more it begins again.
const KEPT: usize = 32;

const WHITE: u32 = 0xFFFF_FFFF;

pub fn label(id: u32, kind: Kind) -> String {
    match kind {
        Kind::Web { .. } => pages::label(id),
        Kind::Editor => editor::label(id),
        Kind::File { .. } => documents::label(id),
    }
}

/// `#rrggbb` as the engine takes a colour. Pure.
fn argb(said: &str) -> Option<u32> {
    let colour = u32::from_str_radix(said.strip_prefix('#')?, 16).ok()?;
    Some(0xFF00_0000 | colour)
}

pub fn open(app: &AppHandle, window: &str, id: u32, kind: Kind, url: &str) {
    let label = label(id, kind);
    app.state::<Browser>().engine.pages().insert(
        id,
        Page {
            label,
            window: window.to_string(),
            kind,
            waits: Some(url.to_string()),
            at: String::new(),
            is_up: false,
            is_heard: false,
            warns: Warns::No,
            lists: 0,
            next: 0,
            calls: HashMap::new(),
            bound: None,
            looks: HashMap::new(),
            disguise: HashMap::new(),
            before: HashMap::new(),
            hears: HashMap::new(),
            began: None,
            menu: None,
            prints_across: false,
        },
    );
    let state = app.state::<AppState>();
    let (profile, ground, keeps) = match kind {
        Kind::Web { private } => (
            match accounts::of(app, id) {
                _ if private => Profile::Private,
                Some(account) => Profile::Account(account),
                None => Profile::Web,
            },
            looks::ground(app, url, private)
                .and_then(argb)
                .unwrap_or(WHITE),
            None,
        ),
        Kind::Editor => (
            Profile::Workspace,
            window::ground(app),
            Some(hosted::app_origin(&state).origin().ascii_serialization()),
        ),
        Kind::File { private } => (
            if private {
                Profile::FilesPrivate
            } else {
                Profile::Files
            },
            window::ground(app),
            Some(OWN.to_string()),
        ),
    };
    send(
        app,
        Order::Page {
            window: window.to_string(),
            page: id,
            profile,
            ground,
            keeps,
        },
    );
    begin(app, id, kind, url);
}

fn begin(app: &AppHandle, id: u32, kind: Kind, url: &str) {
    call(app, id, PAGE, "Page.enable", json!({}));
    playing::begin(app, id, PAGE, false);
    shown::begin(app, id, PAGE, false);
    match kind {
        Kind::Web { private } => {
            begin_disguise(app, id, PAGE, private);
            protected::begin(app, id, PAGE);
            notified::begin(app, id, PAGE);
            call(app, id, PAGE, "Security.enable", json!({}));
            if is_agents(app, id) {
                // An agent works in it out of the person's sight: it takes itself to be in front, and never rests.
                let on = json!({ "enabled": true });
                call(app, id, PAGE, "Emulation.setFocusEmulationEnabled", on);
            }
            // Not in the document it waits on, which would take what the first of its own is to be given back.
            if let Some(script) = looks::first(app, id, private) {
                begin_with(app, id, PAGE, &script, false);
                like(app, id, PAGE, looks::scheme(app, url, private));
            }
        }
        Kind::Editor => {
            tells::begin(app, id);
            let origin = hosted::app_origin(&app.state::<AppState>());
            let scripts = hosted::init_scripts(app, &editor::label(id), &origin);
            begin_own(
                app,
                id,
                scripts
                    .into_iter()
                    .chain([NEVER_RESTS.to_string()])
                    .chain(prints::script()),
            );
        }
        Kind::File { .. } => {
            begin_own(app, id, local_pages::init_scripts(app, PageIn::Browser));
            begin_own(app, id, prints::script());
            // What the tab was lent, and what is all it may read.
            begin_own(
                app,
                id,
                crate::local::lent::of(app, id).map(|lent| lent.init),
            );
        }
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        moved::with(&app, id, kind).await;
        // A restored tab can be made before the cached lists have been read. Waiting at its first
        // subrequest is too late: the document can already have read its player data by then.
        if let Kind::Web { private } = kind {
            let pending = || with_page(&app, id, |page| page.waits.clone()).flatten();
            let Some(mut url) = pending() else { return };
            if let Some(within) = blocker::waits(&app, &url, private) {
                blocker::read_within(&app, &url, private, within).await;
                // A second address may have taken the first one's place while the tab waited.
                let Some(next) = pending() else { return };
                url = next;
            }
            handed(&app, id, private, &url);
        }
        // Answered where the scripts are kept, and after them.
        let _ = tokio::time::timeout(BEGINS_WITHIN, document(&app, id, PAGE)).await;
        if let Some(url) = with_page(&app, id, |page| page.waits.take()).flatten() {
            send(&app, Order::Go { page: id, url });
        }
    });
}

/// Whether an agent opened tab `id`.
fn is_agents(app: &AppHandle, id: u32) -> bool {
    app.state::<Browser>()
        .with_host_of(id, |_, host| host.tabs.get(id).is_some_and(|tab| tab.agent))
        .unwrap_or_default()
}

/// Every document of page `id`'s own begins with `scripts`: a frame of it is somebody else's.
fn begin_own(app: &AppHandle, id: u32, scripts: impl IntoIterator<Item = String>) {
    for script in scripts {
        let script = format!("if (window === window.top) {{\n{script}\n}}");
        let given = json!({ "source": script });
        call(
            app,
            id,
            PAGE,
            "Page.addScriptToEvaluateOnNewDocument",
            given,
        );
    }
}

/// A file of the app's own, for page `id`, one on a file of this computer: what is on such a page is anybody's.
pub fn asset(app: &AppHandle, ask: u64, id: u32, path: &str) {
    let is_file = matches!(
        with_page(app, id, |page| page.kind),
        Some(Kind::File { .. })
    );
    window::served(app, ask, path, move |app, path| {
        window::own_file(app, path).filter(|_| is_file)
    });
}

pub fn go(app: &AppHandle, id: u32, url: &str) {
    let went = with_page(app, id, |page| match &mut page.waits {
        Some(waits) => {
            *waits = url.to_string();
            false
        }
        None => true,
    });
    if went == Some(true) {
        let url = url.to_string();
        send(app, Order::Go { page: id, url });
    }
}

pub fn close(app: &AppHandle, id: u32) {
    let gone = app.state::<Browser>().engine.pages().remove(&id);
    if gone.is_some() {
        super::picks::gone(app, id);
        by_device::gone(app, id);
        send(app, Order::ClosePage { page: id });
    }
}

/// Tab `id` goes back from the warning it stands on. With nothing before that it goes altogether, and not with its window,
/// which it may be alone in.
pub fn leave(app: &AppHandle, id: u32) {
    let browser = app.state::<Browser>();
    let stood = browser.with_host_of(id, |label, host| {
        let tab = host.tabs.get(id)?;
        Some((label.to_string(), tab.back, host.tabs.list().len() == 1))
    });
    let Some((label, came_from, is_alone)) = stood.flatten() else {
        return;
    };
    if came_from {
        act_on(app, &label, Act::Back { id });
        return;
    }
    if is_alone {
        let new = Act::Open {
            url: None,
            beside: None,
            account: None,
        };
        act_on(app, &label, new);
    }
    act_on(app, &label, Act::Close { id });
}

pub fn eval(app: &AppHandle, id: u32, script: &str) {
    let given = json!({ "expression": script });
    call(app, id, PAGE, "Runtime.evaluate", given);
}

pub fn run(app: &AppHandle, id: u32, name: &str, body: String, said: pages::Ran) {
    let (app, name) = (app.clone(), name.to_string());
    tauri::async_runtime::spawn(async move {
        let ran = async {
            let frame = document(&app, id, PAGE).await?;
            let world = world(&app, id, PAGE, frame, &name).await?;
            protocol::run(&app, id, &world, &body).await
        };
        let _ = said.send(ran.await);
    });
}

/* THE LOOKS (looks.rs), as looks/native.rs puts them in WebView2's pages. */

fn like(app: &AppHandle, id: u32, session: &str, scheme: Option<&str>) {
    let features = json!([{ "name": "prefers-color-scheme", "value": scheme.unwrap_or_default() }]);
    let given = json!({ "features": features });
    call(app, id, session, "Emulation.setEmulatedMedia", given);
}

/// Every document `session` begins from now on begins with the looks' `script`, and with the one before it no longer. The
/// document there is runs it as well where it has `begun` without.
fn begin_with(app: &AppHandle, id: u32, session: &str, script: &str, begun: bool) {
    let given = json!({ "source": script, "worldName": looks::WORLD, "runImmediately": begun });
    put(app, id, session, given, |page| &mut page.looks);
}

/// Has every document `session` begins from now on begin with the script `given`, and no longer with the one that was kept
/// in its place.
fn put(app: &AppHandle, id: u32, session: &str, given: Value, place: Place) {
    let added = call(
        app,
        id,
        session,
        "Page.addScriptToEvaluateOnNewDocument",
        given,
    );
    let (app, session) = (app.clone(), session.to_string());
    tauri::async_runtime::spawn(async move {
        let name = name_of(added).await;
        let before = with_page(&app, id, |page| place(page).insert(session.clone(), name));
        if let Some(before) = before.flatten().flatten() {
            take_back(&app, id, &session, &before);
        }
    });
}

async fn name_of(added: protocol::Answer) -> Option<String> {
    let added = added.heard().await.ok()?;
    added["identifier"].as_str().map(str::to_string)
}

fn take_back(app: &AppHandle, id: u32, session: &str, name: &str) {
    let given = json!({ "identifier": name });
    call(
        app,
        id,
        session,
        "Page.removeScriptToEvaluateOnNewDocument",
        given,
    );
}

/// Every document of page `id`'s, and each it begins from now on, is as was just chosen.
pub fn retell(app: &AppHandle, id: u32, private: bool, script: &str, told: &str) {
    let Some((sessions, at)) = with_page(app, id, |page| {
        let sessions: Vec<String> = page.looks.keys().cloned().collect();
        (sessions, page.at.clone())
    }) else {
        return;
    };
    let scheme = looks::scheme(app, &at, private);
    for session in sessions {
        begin_with(app, id, &session, script, false);
        like(app, id, &session, scheme);
    }
    // The page hands it down to its frames (page.ts).
    say_to(app, id, told);
}

/// Runs `line` where the page's own document has the looks' script.
pub fn say_to(app: &AppHandle, id: u32, line: &str) {
    let (app, line) = (app.clone(), line.to_string());
    tauri::async_runtime::spawn(async move {
        if let Ok(world) = world_in(&app, id, looks::WORLD).await {
            say(&app, id, PAGE, &world, &line);
        }
    });
}

async fn world_in(app: &AppHandle, id: u32, name: &str) -> Result<Value, String> {
    let frame = document(app, id, PAGE).await?;
    world(app, id, PAGE, frame, name).await
}

/// `frame` of `session` has a new document, or one that came before anybody listened.
fn has_document(app: &AppHandle, id: u32, session: &str, frame: Value) {
    protected::hears(app, id, session);
    playing::hears(app, id, session, frame.clone());
    shown::hears(app, id, session, frame.clone());
    notified::hears(app, id, session, frame.clone());
    hear_looks(app, id, session, frame);
}

/// Gives the looks' script in `frame`'s document its way out, and hears what it had to say until now.
fn hear_looks(app: &AppHandle, id: u32, session: &str, frame: Value) {
    let (app, session) = (app.clone(), session.to_string());
    tauri::async_runtime::spawn(async move {
        if let Ok(world) = world(&app, id, &session, frame, looks::WORLD).await {
            bind(&app, id, &session, &world, looks::SAY);
            let heard = "globalThis.intenticLooksHeard?.()";
            say(&app, id, &session, &world, heard);
        }
    });
}

/* WHAT A FILTER LIST HAS RUN (blocker.rs), as blocker/webview2.rs hands it to WebView2. */

pub fn host_of(url: &str) -> Option<String> {
    Url::parse(url).ok()?.host_str().map(str::to_string)
}

/// Hands page `id` what is to run at `url` before anything of its own does, unless it has it, and takes back what was to
/// run there before.
pub fn handed(app: &AppHandle, id: u32, private: bool, url: &str) {
    let Some(host) = host_of(url) else {
        return;
    };
    let script = blocker::before(app, url, private, url).unwrap_or_default();
    let last: Option<Vec<Before>> = with_page(app, id, |page| {
        let kept = &mut page.before;
        // Most sites have none.
        if kept.get(&host).map_or("", |kept| &kept.script) == script {
            return None;
        }
        let last = if kept.len() < KEPT {
            kept.remove(&host).into_iter().collect()
        } else {
            kept.drain().map(|(_, last)| last).collect()
        };
        if !script.is_empty() {
            let script = script.clone();
            kept.insert(host.clone(), Before { script, name: None });
        }
        Some(last)
    })
    .flatten();
    let Some(last) = last else {
        return;
    };
    for name in last.into_iter().filter_map(|last| last.name) {
        take_back(app, id, PAGE, &name);
    }
    if script.is_empty() {
        return;
    }
    let given = json!({ "source": script, "runImmediately": true });
    let added = call(
        app,
        id,
        PAGE,
        "Page.addScriptToEvaluateOnNewDocument",
        given,
    );
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let Some(name) = name_of(added).await else {
            return;
        };
        let is_kept = with_page(&app, id, |page| {
            let kept = page.before.get_mut(&host)?;
            (kept.script == script).then(|| kept.name = Some(name.clone()))
        });
        if is_kept.flatten().is_none() {
            take_back(&app, id, PAGE, &name);
        }
    });
}

/// What is blocked is chosen anew: every site page `id` has something for is asked about again.
pub fn begins_anew(app: &AppHandle, id: u32, private: bool) {
    let hosts: Vec<String> =
        with_page(app, id, |page| page.before.keys().cloned().collect()).unwrap_or_default();
    for host in hosts {
        handed(app, id, private, &format!("https://{host}/"));
    }
}

/* WHAT A SITE LEARNS OF THIS COMPUTER (blocker/disguise.rs). */

/// Every document of `session` begins disguised, and has the engine say what is made in it: its frames, and where they are
/// to be held, all it can be, since what is held and not said waits for ever. Not a service worker: held as its site puts
/// it in the place of another, the engine forgets to let one of the two go (looks/native.rs has the same on Windows).
fn begin_disguise(app: &AppHandle, id: u32, session: &str, private: bool) {
    if let Some(script) = blocker::disguise::for_every_page(app, private) {
        let given = json!({ "source": script, "runImmediately": true });
        put(app, id, session, given, |page| &mut page.disguise);
    }
    attach(app, id, session);
}

fn attach(app: &AppHandle, id: u32, session: &str) {
    let holds = blocker::holds(app);
    let filter = if holds {
        json!([
            { "type": "browser", "exclude": true },
            { "type": "tab", "exclude": true },
            { "type": "service_worker", "exclude": true },
            {},
        ])
    } else {
        json!([{ "type": "iframe" }])
    };
    let given = json!({
        "autoAttach": true,
        "waitForDebuggerOnStart": holds,
        "flatten": true,
        "filter": filter,
    });
    call(app, id, session, "Target.setAutoAttach", given);
}

/// What a site is told was chosen anew: each document page `id` begins from now on goes by it.
pub fn disguise(app: &AppHandle, id: u32, private: bool) {
    let sessions: Vec<String> =
        with_page(app, id, |page| page.disguise.keys().cloned().collect()).unwrap_or_default();
    for session in sessions {
        begin_disguise(app, id, &session, private);
    }
}

/* USER SCRIPTS (scripts.rs). */

/// Says each document page `id` begins, by its address.
pub fn begins(app: &AppHandle, id: u32, began: impl Fn(String) + Send + Sync + 'static) {
    with_page(app, id, |page| page.began = Some(Arc::new(began)));
}

/// Hears `say` from every document page `id` shows from now on. It is bound to one world as that world is made
/// ([`run_script`]), so nothing else on the page can say it.
pub fn hear(app: &AppHandle, id: u32, say: String, heard: impl Fn(String) + Send + Sync + 'static) {
    with_page(app, id, |page| page.hears.insert(say, Arc::new(heard)));
}

/// Runs `sources` one after another in the world `name` of the document there, with `says` bound there first, and `last`
/// after them.
pub fn run_script(
    app: &AppHandle,
    id: u32,
    name: String,
    says: Option<String>,
    sources: Vec<String>,
    last: Option<scripts::Last>,
) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let Ok(world) = world_in(&app, id, &name).await else {
            return;
        };
        if let Some(says) = says {
            bind(&app, id, PAGE, &world, &says);
        }
        for source in sources {
            say(&app, id, PAGE, &world, &source);
        }
        if let Some((body, said)) = last {
            let _ = said.send(protocol::run(&app, id, &world, &body).await);
        }
    });
}

/* WHAT THE ENGINE SAYS OF IT. */

/// The page `word` is of, where it is of one. Pure.
fn of(word: &Word) -> Option<u32> {
    match word {
        Word::Address { page, .. }
        | Word::Title { page, .. }
        | Word::Icon { page }
        | Word::Going { page, .. }
        | Word::Loading { page, .. }
        | Word::Steps { page, .. }
        | Word::Failed { page, .. }
        | Word::Crashed { page }
        | Word::Ready { page }
        | Word::PageGone { page }
        | Word::Sounds { page }
        | Word::Watches { page, .. }
        | Word::Protocol { page }
        | Word::Link { page, .. }
        | Word::Opens { page, .. }
        | Word::Dropped { page, .. }
        | Word::Key { page, .. }
        | Word::Keyboard { page }
        | Word::Wants { page }
        | Word::Found { page, .. }
        | Word::Chosen { page, .. }
        | Word::Copy { page, .. } => Some(*page),
        Word::Up { .. }
        | Word::Window { .. }
        | Word::WindowGone { .. }
        | Word::WindowLink { .. }
        | Word::WindowDropped { .. }
        | Word::Stray { .. }
        | Word::Fetched { .. }
        | Word::Processes { .. }
        | Word::Ask { .. } => None,
    }
}

/// Has the engine say where page `id` has been; `else_` is heard where it does not.
fn list(app: &AppHandle, id: u32, else_: Option<Said>) {
    let been = call(app, id, PAGE, "Page.getNavigationHistory", json!({}));
    let asked = with_page(app, id, |page| {
        page.lists += 1;
        page.lists
    });
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let been = been.heard().await.ok();
        let is_last = asked.is_some() && with_page(&app, id, |page| page.lists) == asked;
        let been = been.as_ref().and_then(pages::stops_in).or(else_);
        if let Some(been) = been.filter(|_| is_last) {
            super::super::hear(&app, id, been);
        }
    });
}

pub fn heard(app: &AppHandle, word: Word, bytes: Vec<u8>) {
    // Nothing is heard of a page that was closed, which its tab may go on without, or have another in the place of.
    if let Some(id) = of(&word) {
        let is_ready = matches!(word, Word::Ready { .. });
        let is_heard = with_page(app, id, |page| {
            page.is_up |= is_ready;
            page.is_up
        });
        if is_heard != Some(true) {
            return;
        }
    }
    let kind = |id: u32| with_page(app, id, |page| page.kind);
    // What the system's engines are heard to say of each (editor.rs and documents.rs, where they build one).
    let hear = |id: u32, said: Said| {
        let is_heard = match kind(id) {
            Some(Kind::Editor) => {
                matches!(said, Said::Title(_) | Said::Address(_) | Said::Loading(_))
            }
            Some(Kind::File { .. }) => matches!(said, Said::Loading(_) | Said::Crashed),
            _ => true,
        };
        if is_heard {
            super::super::hear(app, id, said);
        }
    };
    match word {
        // What an engine calls the page it draws where none came: the address stays the one that was asked for.
        Word::Address { url, .. } if url.starts_with("chrome-error:") => {}
        Word::Address { page, url } => {
            let was = with_page(app, page, |page| {
                std::mem::replace(&mut page.at, url.clone())
            });
            if was.as_ref().is_some_and(String::is_empty) {
                // What it was made on is no page to go back to.
                call(app, page, PAGE, "Page.resetNavigationHistory", json!({}));
            }
            let is_new = was.is_some_and(|was| was != url);
            hear(page, Said::Address(url));
            if is_new && matches!(kind(page), Some(Kind::Web { .. } | Kind::Editor)) {
                list(app, page, None);
            }
        }
        Word::Title { page, title } => hear(page, Said::Title(title)),
        Word::Icon { page } => hear(
            page,
            Said::Icon(if bytes.is_empty() {
                String::new()
            } else {
                pages::inline_png(&bytes)
            }),
        ),
        Word::Going { page, url } => {
            if let Some(Kind::Web { private }) = with_page(app, page, |page| page.kind) {
                like(app, page, PAGE, looks::scheme(app, &url, private));
                handed(app, page, private, &url);
            }
            hear(page, Said::Going(url));
        }
        Word::Loading { page, loading } => {
            hear(page, Said::Loading(loading));
            // A site is as large as it was made last, in whichever tab.
            if !loading && matches!(kind(page), Some(Kind::Web { .. })) {
                ask_size(app, page);
            }
        }
        Word::Steps {
            page,
            back,
            forward,
        } => {
            if let Some(Kind::Web { .. } | Kind::Editor) = kind(page) {
                list(app, page, Some(Said::Steps { back, forward }));
            }
        }
        Word::Sounds { page } => {
            with_page(app, page, |page| page.is_heard = true);
        }
        Word::Watches { page, on } => sharing::watches(app, page, on),
        Word::Failed {
            page, url, name, ..
        } => failed(app, page, &url, &name),
        Word::Crashed { page } => {
            if kind(page) == Some(Kind::Editor) {
                let step = wire::Step::Reload;
                send(app, Order::Step { page, step });
            }
            super::super::playing::over(app, page, None);
            shown::over(page);
            hear(page, Said::Crashed);
        }
        Word::PageGone { page } => {
            drop(app.state::<Browser>().engine.pages().remove(&page));
            shown::over(page);
            sharing::ended(app, page);
            by_device::gone(app, page);
        }
        Word::Protocol { page } => {
            protocol::heard(app, page, &bytes, |session, method, given| {
                by_device::heard(app, page, session, method, &given);
                happened(app, page, session, method, given);
            });
        }
        Word::Link { page, url } => link(app, page, &url),
        Word::Opens { page, url, front } => opens(app, page, &url, front),
        // A sandbox has a use of its own for files, and what it does not take is nobody's.
        Word::Dropped { page, files } if kind(page) != Some(Kind::Editor) => {
            let files = files.into_iter().map(Into::into).collect();
            drops::open(app, Onto::Tab(page), files);
        }
        Word::Key { page, press } => {
            let held = keys::Held {
                ctrl: press.ctrl,
                shift: press.shift,
                alt: press.alt,
            };
            let key = u32::try_from(press.code).ok().and_then(keys::Key::of_code);
            if let Some(key) = key {
                super::super::pressed(app, page, key, held);
            }
        }
        Word::Keyboard { page } => super::super::keys_in_pane(app, page),
        Word::Wants { page } => notified::come(app, page),
        Word::Found {
            page,
            count,
            at,
            whole,
        } => find::found(app, page, count, at, whole),
        Word::Chosen { page, ask, row } => {
            let up = with_page(app, page, |page| page.menu.take()).flatten();
            let does = up
                .filter(|(of, _)| *of == ask)
                .and_then(|(_, does)| does.into_iter().nth(usize::try_from(row).ok()?));
            if let Some(does) = does {
                super::super::chosen(app, page, does);
            }
        }
        Word::Copy { page, text } => {
            let (say, _) = oneshot::channel();
            run(app, page, pages::WORLD, copying(&text), say);
        }
        Word::Fetched {
            path,
            received,
            total,
            state,
        } => {
            let state = match state {
                wire::Fetch::Going => downloads::State::Going,
                wire::Fetch::Done => downloads::State::Done,
                wire::Fetch::Failed => downloads::State::Failed,
                wire::Fetch::Stopped => downloads::State::Stopped,
            };
            if let Some((file, state)) = fetches::heard(app, path.into(), state) {
                if !printing::heard(app, &file, state) {
                    downloads::heard(app, &file, received, total, state);
                }
            }
        }
        // A page is spoken to before it is ready, which the other side keeps for it. The rest is said of a window (engine.rs `heard`).
        Word::Ready { .. }
        | Word::Up { .. }
        | Word::Window { .. }
        | Word::WindowGone { .. }
        | Word::WindowLink { .. }
        | Word::WindowDropped { .. }
        | Word::Stray { .. }
        | Word::Dropped { .. }
        | Word::Processes { .. }
        | Word::Ask { .. } => {}
    }
}

/// Has the page put `text` on the clipboard, by whichever of its hands works on a page without a secret to keep. Pure.
fn copying(text: &str) -> String {
    format!(
        "const put = (event) => {{ event.clipboardData.setData('text/plain', {}); event.preventDefault(); event.stopImmediatePropagation(); }};\n\
         window.addEventListener('copy', put, {{ capture: true, once: true }});\n\
         document.execCommand('copy');\n\
         window.removeEventListener('copy', put, true);\n\
         return '';",
        json!(text)
    )
}

/// Has it said how large page `id` is, as the engine draws it.
fn ask_size(app: &AppHandle, id: u32) {
    let said = call(app, id, PAGE, "Page.getLayoutMetrics", json!({}));
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let Ok(said) = said.heard().await else {
            return;
        };
        if let Some(size) = said["cssVisualViewport"]["zoom"].as_f64() {
            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
            let size = (size * 100.0).round() as u32;
            super::super::hear(&app, id, Said::Zoom(size));
        }
    });
}

fn happened(app: &AppHandle, id: u32, session: &str, method: &str, given: Value) {
    let private = match with_page(app, id, |page| page.kind) {
        Some(Kind::Web { private }) => private,
        // Of a page that is no site's only what plays there is asked, and a sandbox's tells the app things.
        Some(kind) => {
            match method {
                "Page.frameNavigated" => {
                    let frame = &given["frame"];
                    if kind == Kind::Editor && frame["parentId"].is_null() {
                        tells::hears(app, id);
                        room::begins(app, id, !frame["unreachableUrl"].is_null());
                    }
                    playing::hears(app, id, session, given["frame"]["id"].clone());
                    shown::hears(app, id, session, given["frame"]["id"].clone());
                }
                "Runtime.bindingCalled"
                    if given["name"] == playing::SAY || given["name"] == shown::SAY =>
                {
                    said(app, id, session, given);
                }
                "Runtime.bindingCalled" if kind == Kind::Editor && given["name"] == tells::SAY => {
                    link(app, id, given["payload"].as_str().unwrap_or_default());
                }
                _ => {}
            }
            return;
        }
        None => return,
    };
    match method {
        "Runtime.bindingCalled" => said(app, id, session, given),
        "Network.deviceBoundSessionsAdded" if session == PAGE => {
            let waits = with_page(app, id, |page| page.bound.take()).flatten();
            if let Some(waits) = waits {
                let _ = waits.send(given);
            }
        }
        // By the keys or the wheel, in this tab or another of its site's.
        "Page.frameResized" if session == PAGE => ask_size(app, id),
        "Page.frameNavigated" => {
            let frame = &given["frame"];
            if session == PAGE && frame["parentId"].is_null() {
                blocker::begun(app, id);
                protected::moved(app, id);
                sharing::ended(app, id);
                with_page(app, id, |page| {
                    page.is_heard = false;
                    if page.warns == Warns::Now {
                        page.warns = Warns::No;
                    }
                });
                let url = frame["url"].as_str().unwrap_or_default();
                let is_dangerous = dangers::is_known(app, url);
                super::super::hear(app, id, Said::Dangerous(is_dangerous));
                let began = with_page(app, id, |page| page.began.clone()).flatten();
                if let (Some(began), false) = (began, url.is_empty()) {
                    began(url.to_string());
                }
            }
            has_document(app, id, session, frame["id"].clone());
        }
        // What the address bar's padlock says of it, which an address alone does not: a person may have gone on to a site
        // that could not prove itself, and a page may bring things that travelled in the open.
        "Security.visibleSecurityStateChanged" if session == PAGE => {
            let state = &given["visibleSecurityState"]["securityState"];
            let is_unproven = state
                .as_str()
                .is_some_and(|state| state.starts_with("insecure"));
            super::super::hear(app, id, Said::Unproven(is_unproven));
        }
        // Passwords run on each page once it is read.
        "Page.domContentEventFired" if session == PAGE => {
            let warns = with_page(app, id, |page| {
                let is_next = page.warns == Warns::Next;
                if is_next {
                    page.warns = Warns::Now;
                }
                is_next
            });
            if warns == Some(true) {
                eval(app, id, MADE_OURS);
                return;
            }
            if let Some(script) = passwords::script(app, private) {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    if let Ok(world) = world_in(&app, id, passwords::WORLD).await {
                        bind(&app, id, PAGE, &world, passwords::SAY);
                        say(&app, id, PAGE, &world, &script);
                    }
                });
            }
        }
        "Target.attachedToTarget" => {
            let Some(own) = given["sessionId"].as_str() else {
                return;
            };
            let at = with_page(app, id, |page| page.at.clone()).unwrap_or_default();
            // As it is now: a choice may have been made since the page was.
            match given["targetInfo"]["type"].as_str() {
                Some("iframe") => {
                    let url = given["targetInfo"]["url"].as_str().unwrap_or_default();
                    frame_begins(app, id, own, private, &at, url);
                }
                Some("worker") => {
                    if let Some(script) = blocker::disguise::for_page(app, &at, private) {
                        let given = json!({ "expression": script });
                        call(app, id, own, "Runtime.evaluate", given);
                    }
                    // It may have workers of its own.
                    attach(app, id, own);
                }
                _ => {}
            }
            // Whatever it is, and whatever became of the above.
            if given["waitingForDebugger"] == true {
                call(app, id, own, "Runtime.runIfWaitingForDebugger", json!({}));
            }
        }
        "Target.detachedFromTarget" => {
            if let Some(gone) = given["sessionId"].as_str() {
                with_page(app, id, |page| {
                    page.looks.remove(gone);
                    page.disguise.remove(gone);
                });
            }
        }
        _ => {}
    }
}

/// A frame of another site's at `url` was made in the page at `at`, with the session `own`.
fn frame_begins(app: &AppHandle, id: u32, own: &str, private: bool, at: &str, url: &str) {
    call(app, id, own, "Page.enable", json!({}));
    begin_disguise(app, id, own, private);
    protected::begin(app, id, own);
    playing::begin(app, id, own, true);
    shown::begin(app, id, own, true);
    if let Some(script) = looks::script(app, private) {
        begin_with(app, id, own, &script, true);
        like(app, id, own, looks::scheme(app, at, private));
    }
    if let Some(script) = blocker::before(app, at, private, url) {
        let given = json!({ "source": script, "runImmediately": true });
        call(app, id, own, "Page.addScriptToEvaluateOnNewDocument", given);
    }
    // A document that came before anybody listened for one.
    let (app, own) = (app.clone(), own.to_string());
    tauri::async_runtime::spawn(async move {
        if let Ok(frame) = document(&app, id, &own).await {
            has_document(&app, id, &own, frame);
        }
    });
}

/// A script said something by the function it was given, out of a world of its own.
fn said(app: &AppHandle, id: u32, session: &str, given: Value) {
    let name = given["name"].as_str().unwrap_or_default();
    let text = given["payload"].as_str().unwrap_or_default();
    // Back into the very world that asked, which is gone with its document.
    let back = {
        let (app, session) = (app.clone(), session.to_string());
        let world = given["executionContextId"].clone();
        move |line: String| say(&app, id, &session, &world, &line)
    };
    match name {
        looks::SAY => looks::heard(
            app,
            id,
            text,
            move |answer| back(format!("globalThis.intenticLooksGive?.(...{answer});")),
            |code, is_page, then| come_to(app, id, session, &code, is_page, then),
        ),
        passwords::SAY => passwords::heard(app, id, text, back),
        notified::SAY => notified::come(app, id),
        playing::SAY => playing::heard(app, id, session, &given["executionContextId"], text),
        shown::SAY => shown::heard(id, text),
        name if protected::heard(app, id, name) => {}
        name => {
            let hears = with_page(app, id, |page| page.hears.get(name).cloned());
            if let Some(hears) = hears.flatten() {
                hears(text.to_string());
            }
        }
    }
}

/// Runs `code` in the world of the page's own that `session` begins with, and says whether it came to something. That is
/// the page itself, or a frame of another site's; one of its own site's is in the page's session, and is told no.
fn come_to(
    app: &AppHandle,
    id: u32,
    session: &str,
    code: &str,
    is_page: bool,
    then: impl FnOnce(bool) + Send + 'static,
) {
    if is_page != (session == PAGE) {
        return then(false);
    }
    let ran = call(app, id, session, "Runtime.evaluate", looks::whether(code));
    tauri::async_runtime::spawn(async move {
        then(ran.heard().await.is_ok_and(|ran| looks::is_so(&ran)));
    });
}

/// What the engine's own page about a site is made to go to where the person leaves it, for the app to hear of.
const LEAVE: &str = "leave:";

/// The engine's own page for a site that cannot prove itself has a line that is Chrome's to say, and a way back that with no
/// page before it is Chrome's new tab, which there is none of here. Its other pages, about the clock say, have a button of
/// their own in that place.
const MADE_OURS: &str = "document.getElementById('enhanced-protection-message')?.remove();
if (loadTimeDataRaw?.type === 'SSL') {
    document.getElementById('primary-button')?.addEventListener('click', (press) => {
        press.stopImmediatePropagation();
        location.href = 'leave:';
    }, true);
}";

/// The engine draws nothing where no page came, but for a site that cannot prove what it is: the way on from there is the
/// engine's to give, and not every site has one. A press in a page of the app's own could be its site's as well.
fn failed(app: &AppHandle, id: u32, url: &str, reason: &str) {
    let is_web = matches!(with_page(app, id, |page| page.kind), Some(Kind::Web { .. }));
    if is_web && reason.starts_with("ERR_CERT_") {
        with_page(app, id, |page| page.warns = Warns::Next);
        return;
    }
    let (app, html) = (
        app.clone(),
        sheets::nothing_came(url, reason, app.state::<AppState>().worn()),
    );
    tauri::async_runtime::spawn(async move {
        if let Ok(frame) = document(&app, id, PAGE).await {
            let given = json!({ "frameId": frame, "html": html });
            call(&app, id, PAGE, "Page.setDocumentContent", given);
        }
    });
}

/// It was to go where no page is: to the app, or to another program.
fn link(app: &AppHandle, id: u32, url: &str) {
    let page = with_page(app, id, |page| (page.label.clone(), page.kind, page.warns));
    let Some((label, kind, warns)) = page else {
        return;
    };
    if warns == Warns::Now && url == LEAVE {
        return leave(app, id);
    }
    let Ok(to) = Url::parse(url) else {
        return;
    };
    // Off the thread that hears the engine, which every other page waits for.
    let (app, link) = (app.clone(), url.to_string());
    tauri::async_runtime::spawn(async move {
        match (address::goes(&to), kind) {
            // Out of the site its tab is pinned on.
            (address::Goes::Here, Kind::Web { .. }) => {
                super::super::opened_from(&app, id, &link, true);
            }
            (address::Goes::App, Kind::Web { .. }) => {
                crate::handle_intentic_link(&app, &link, Source::External);
            }
            (address::Goes::App, Kind::Editor) => {
                let source = Source::App { window: &label };
                crate::handle_intentic_link(&app, &link, source);
            }
            (_, Kind::Editor) => hosted::take_out(&app, &label, &to),
            (_, Kind::File { .. }) => documents::leaves(&app, id, &to),
            (address::Goes::System, _) => {
                use tauri_plugin_opener::OpenerExt;
                let _ = app.opener().open_url(link, None::<&str>);
            }
            _ => {}
        }
    });
}

/// It asks for a tab.
fn opens(app: &AppHandle, id: u32, url: &str, front: bool) {
    let Some((label, kind)) = with_page(app, id, |page| (page.label.clone(), page.kind)) else {
        return;
    };
    match (kind, Url::parse(url)) {
        (Kind::Editor, Ok(url)) => hosted::take_out(app, &label, &url),
        (Kind::File { .. }, Ok(url)) => documents::leaves(app, id, &url),
        (Kind::Web { .. }, Ok(_)) if !blocker::is_advert(app, id, url) => {
            super::super::opened_from(app, id, url, front);
        }
        _ => {}
    }
}

/* WHAT IT ASKS. */

/// Whether page `id` may have a window on `url`, one that asked for a `size`. Only a web page has one of the engine's: what
/// a sandbox opens is a tab, or a window with a strip's way back (windows/hosted.rs `new_window`), and what a file does, a
/// tab. One it only has printed is the engine's too, and nobody sees it (prints.rs).
pub fn may_pop(app: &AppHandle, id: u32, url: &str, size: Option<(f64, f64)>) -> bool {
    let Some((label, kind)) = with_page(app, id, |page| (page.label.clone(), page.kind)) else {
        return false;
    };
    if prints::is_window(app, id, url) {
        return true;
    }
    let Ok(to) = Url::parse(url) else {
        return false;
    };
    match kind {
        Kind::Web { .. } => return !blocker::is_advert(app, id, url),
        Kind::File { .. } => documents::leaves(app, id, &to),
        Kind::Editor => {
            let origin = hosted::app_origin(&app.state::<AppState>());
            let size = size.map(|(width, height)| LogicalSize::new(width, height));
            hosted::new_window(app, &label, to, &origin, size, None);
        }
    }
    false
}

pub fn menu(app: &AppHandle, ask: u64, id: u32, under: wire::Under, theirs: Vec<wire::Theirs>) {
    let web = |url: Option<String>| Some(address::web(&url?)?.to_string());
    let under = menu::Under {
        link: web(under.link),
        image: web(under.image),
        selected: under.selected,
        field: under.field,
    };
    let theirs: Vec<menu::Theirs> = theirs
        .into_iter()
        .map(|row| menu::Theirs {
            name: row.name.into_owned(),
            line: row.line,
        })
        .collect();
    let is_site = with_page(app, id, |page| page.kind) != Some(Kind::Editor);
    let (words, private) = super::super::menu_words(app, id);
    let mut does = Vec::new();
    let mut numbered = |what: Does| {
        does.push(what);
        i32::try_from(does.len() - 1).unwrap_or_default()
    };
    let rows = menu::rows(&theirs, &under, words.as_ref().filter(|_| is_site), private)
        .into_iter()
        .map(|row| match row {
            menu::Row::Theirs(at) => wire::Row::Theirs(at),
            menu::Row::Line => wire::Row::Line,
            menu::Row::Own(label, what) => wire::Row::Own(label, numbered(what)),
            menu::Row::Under(label, rows) => wire::Row::Under(
                label,
                rows.into_iter()
                    .map(|(label, what)| (label, numbered(what)))
                    .collect(),
            ),
        })
        .collect();
    with_page(app, id, |page| page.menu = Some((ask, does)));
    let reply = Reply {
        rows: Some(rows),
        ..Reply::default()
    };
    answer(app, ask, reply);
}

/// The headers of what is answered in a site's place. A stand-in is for whoever asked, on another site or not. One told no
/// is told nothing more, as of a site that cannot be reached. Pure.
fn heads(status: i32, origin: Option<String>) -> Vec<(String, String)> {
    let mut heads = vec![("Cache-Control".to_string(), "no-store".to_string())];
    if status == 200 {
        let credentials = origin.is_some();
        heads.push((
            "Access-Control-Allow-Origin".into(),
            origin.unwrap_or_else(|| "*".into()),
        ));
        if credentials {
            heads.push(("Access-Control-Allow-Credentials".into(), "true".into()));
        }
    }
    heads
}

/// What a page, or a frame of it, asks for; of a window it opened (`popup`), only its documents.
pub struct Asked {
    pub popup: bool,
    pub url: String,
    pub from: String,
    pub kind: Cow<'static, str>,
    pub method: String,
    pub origin: Option<String>,
}

impl Asked {
    /// As the lists are asked about it.
    fn judged(&self) -> blocker::Asked<'_> {
        blocker::Asked {
            url: &self.url,
            from: &self.from,
            kind: &self.kind,
            method: &self.method,
        }
    }
}

pub fn judged(app: &AppHandle, ask: u64, id: u32, mut asked: Asked) {
    let page = with_page(app, id, |page| (page.at.clone(), page.kind));
    let Some((mut at, Kind::Web { private })) = page else {
        return goes(app, ask, false);
    };
    // The page itself is let through, unless it is known to do harm.
    if asked.kind == "document" {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            match dangers::instead(&app, id, &asked.url, private, asked.popup).await {
                None => goes(&app, ask, blocker::is_strict(&app, &asked.url, private)),
                Some(warning) => {
                    let reply = Reply {
                        status: 200,
                        headers: dangers::heads(),
                        mime: "text/html".into(),
                        ..Reply::default()
                    };
                    answer_with(&app, ask, reply, warning.into_bytes());
                }
            }
        });
        return;
    }
    // A frame that is only being made is on nothing yet, and a page may ask before it has said where it is.
    if address::web(&asked.from).is_none() {
        asked.from.clone_from(&at);
    } else if address::web(&at).is_none() {
        at.clone_from(&asked.from);
    }
    let Some(within) = blocker::waits(app, &at, private) else {
        return judge(app, ask, id, &at, private, asked);
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        blocker::read_within(&app, &at, private, within).await;
        judge(&app, ask, id, &at, private, asked);
    });
}

/// It may go, and where its page is `strict` it says that its reader is not to be sold (globalprivacycontrol.org).
fn goes(app: &AppHandle, ask: u64, strict: bool) {
    let said = strict.then(|| ("Sec-GPC".to_string(), "1".to_string()));
    let reply = Reply {
        yes: true,
        headers: said.into_iter().collect(),
        ..Reply::default()
    };
    answer(app, ask, reply);
}

fn judge(app: &AppHandle, ask: u64, id: u32, at: &str, private: bool, asked: Asked) {
    let request = asked.judged();
    if let Some(instead) = blocker::judged(app, id, at, private, &request) {
        return ends(app, ask, at, private, asked.origin, Some(instead));
    }
    // By the name that is really behind the one asked for, which may have to be looked up first.
    match blocker::cloaked::judged(app, id, at, private, &request) {
        Ok(found) => ends(app, ask, at, private, asked.origin, found),
        Err(name) => {
            let (app, at) = (app.clone(), at.to_string());
            tauri::async_runtime::spawn(async move {
                name.comes().await;
                let found = blocker::cloaked::judged(&app, id, &at, private, &asked.judged());
                ends(&app, ask, &at, private, asked.origin, found.unwrap_or(None));
            });
        }
    }
}

/// Answers for a request with what was found to say `instead` of its site, or lets it go.
fn ends(
    app: &AppHandle,
    ask: u64,
    at: &str,
    private: bool,
    origin: Option<String>,
    instead: Option<blocker::Instead>,
) {
    match instead {
        None => goes(app, ask, blocker::is_strict(app, at, private)),
        Some(instead) => {
            let reply = Reply {
                status: instead.status,
                headers: heads(instead.status, origin),
                mime: instead.kind,
                ..Reply::default()
            };
            answer_with(app, ask, reply, instead.body);
        }
    }
}

/// What a page may use of this computer is asked of the person (permissions.rs); what the sandboxes' page needs of it, the
/// app gave it already (microphone.rs).
pub fn may(app: &AppHandle, ask: u64, id: u32, origin: String, wants: &[Cow<'static, str>]) {
    let said = move |app: &AppHandle, yes: bool| {
        let reply = Reply {
            yes,
            ..Reply::default()
        };
        answer(app, ask, reply);
    };
    let Some((kind, at)) = with_page(app, id, |page| (page.kind, page.at.clone())) else {
        return said(app, false);
    };
    if kind == Kind::Editor {
        let own = hosted::app_origin(&app.state::<AppState>());
        let is_own = Url::parse(&origin).is_ok_and(|origin| origin.origin() == own.origin());
        // Not its "screen": a yes sends whatever is on it. The camera is for a call, as the system's engines give it.
        const GIVEN: [&str; 4] = ["microphone", "camera", "clipboard-read", "local-network"];
        return said(
            app,
            is_own && wants.iter().all(|want| GIVEN.contains(&want.as_ref())),
        );
    }
    // Its file is read from the app's own server, on this computer.
    if let Kind::File { .. } = kind {
        return said(app, wants.iter().all(|want| want == "local-network"));
    }
    let site = address::origin(&at).filter(|_| wants.iter().any(|want| want == "screen"));
    let wanted: Option<Vec<Permission>> = wants
        .iter()
        .map(|want| match want.as_ref() {
            "camera" => Some(Permission::Camera),
            "microphone" => Some(Permission::Microphone),
            "geolocation" => Some(Permission::Geolocation),
            "notifications" => Some(Permission::Notifications),
            "clipboard-read" => Some(Permission::ClipboardRead),
            "screen" => Some(Permission::Screen),
            _ => None,
        })
        .collect();
    let Some(wanted) = wanted else {
        return said(app, false);
    };
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let answer = handle.clone();
        permissions::asked(
            &handle,
            id,
            &at,
            wanted,
            Box::new(move |yes| {
                if let Some(site) = site.filter(|_| yes) {
                    sharing::let_see(&answer, id, &site);
                }
                said(&answer, yes);
            }),
        );
    });
}

/// Tab `id`'s page has something for the person to keep.
pub fn downloads(app: &AppHandle, ask: u64, id: u32, url: &str, name: &str) {
    // It is that page's to the engine, and may end with it.
    app.state::<Browser>().stands().busy(id);
    let to = prints::file(app, id, url, name).or_else(|| {
        let name = prints::own_name(app, id, name).unwrap_or(name);
        downloads::begin(app, Some(id), url, name.as_ref())
    });
    let reply = Reply {
        text: to.map(|file| fetches::to(app, file).to_string_lossy().into_owned()),
        ..Reply::default()
    };
    answer(app, ask, reply);
}

/// The download that goes to `file` is not wanted any more.
pub fn stop_fetch(app: &AppHandle, file: &std::path::Path) {
    if let Some(at) = fetches::of(app, file) {
        let path = at.to_string_lossy().into_owned();
        send(app, Order::StopFetch { path });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_ground_is_the_colour_it_says() {
        assert_eq!(argb("#1f1f1f"), Some(0xFF1F_1F1F));
        assert_eq!(argb("red"), None);
    }

    #[test]
    fn a_stand_in_is_let_through_to_whoever_asked() {
        assert_eq!(heads(403, Some("https://a.test".into())).len(), 1);
        let given = heads(200, Some("https://a.test".into()));
        assert!(given.contains(&(
            "Access-Control-Allow-Origin".into(),
            "https://a.test".into()
        )));
        assert!(heads(200, None).contains(&("Access-Control-Allow-Origin".into(), "*".into())));
    }

    #[test]
    fn a_page_has_been_where_the_engine_lists_but_for_what_it_was_made_on() {
        let been = |at: usize, list: &[&str]| {
            let list: Vec<Value> = list.iter().map(|url| json!({ "url": url })).collect();
            pages::stops_in(&json!({ "currentIndex": at, "entries": list }))
        };
        let stops = |at: usize, list: &[&str]| {
            let list = list.iter().map(ToString::to_string).collect();
            Some(Said::Stops { list, at })
        };
        let (a, b) = ("https://a.test/", "https://b.test/");
        assert_eq!(been(1, &["about:blank", a, b]), stops(0, &[a, b]));
        assert_eq!(been(1, &[a, b]), stops(1, &[a, b]));
        assert_eq!(pages::stops_in(&json!({ "error": "gone" })), None);
    }

    #[test]
    fn what_is_copied_is_said_as_text_and_not_as_script() {
        assert!(copying("a'); alert(1); ('\n").contains(r#""a'); alert(1); ('\n""#));
    }
}
