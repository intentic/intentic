//! INTENTIC BROWSER ON THIS COMPUTER (2026-12-22, docs/architecture/browser.md): web pages that run here, with the
//! person's own sign-ins, needing no sandbox, no account and no network of Intentic's.
//!
//! It is drawn in two places by one page of the editor's (the web's local/browser/LocalBrowser.vue): a window of its own
//! (`browser-<n>`, what the system opens a link in), and the Browser tile of This computer (`home`, `files-<n>`). Each
//! such page is a HOST: it draws the strip, the address bar and the new tab, and says which rectangle it leaves for the
//! page in front. The app keeps the tabs, lays each one's webview over that rectangle (browser/pages.rs), and tells the
//! host what its tabs are at every change.

mod address;
pub mod agent_access;
pub mod asking;
mod cookies;
mod default_app;
mod extensions;
mod history;
pub mod identity;
mod keys;
mod pages;
mod passwords;
mod permissions;
pub mod sandboxes;
pub mod send;
mod session;
mod tabs;

use history::{Answer, Forget, History};
use keys::{chord, Chord, Held, Key};
use pages::Step;
use permissions::{Asking, Asks, Permission, Permissions, Reply, Setting};
use serde::{Deserialize, Serialize};
use session::{Kept, Session};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use tabs::{Tab, Tabs};
use tauri::{AppHandle, Emitter, EventTarget, Manager, Webview, WindowEvent};

/// The label prefix of a window that is the browser and nothing else.
pub const WINDOW: &str = "browser-";

pub const NAME: &str = "Intentic Browser";

/// The launch argument the browser's own entry in the system passes: open the browser, on the address after it if any.
pub const ARG: &str = "--browser";

const STATE_EVENT: &str = "browser://state";
const ASK_EVENT: &str = "browser://ask";
const BOOKMARKS_EVENT: &str = "browser://bookmarks";

/// The rectangle a host leaves for the page in front, in its own CSS pixels, of which its page is `viewport` wide. An
/// engine may draw a CSS pixel larger than one of the window's (WebKitGTK follows the desktop's font size), so a place is
/// taken by how much of the host it is ([`Place::over`]).
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
pub struct Place {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub viewport: f64,
}

impl Place {
    /// The place in the pixels of a host drawn `width` of them wide, on whole ones, its edges rounded rather than its size
    /// so two neighbours never leave a line between them. Pure.
    fn over(self, width: f64) -> Self {
        let scale = if self.viewport > 0.0 && width > 0.0 {
            width / self.viewport
        } else {
            1.0
        };
        let (x, y) = ((self.x * scale).round(), (self.y * scale).round());
        Place {
            x,
            y,
            width: ((self.x + self.width) * scale).round() - x,
            height: ((self.y + self.height) * scale).round() - y,
            viewport: width,
        }
    }
}

#[derive(Default)]
struct Host {
    tabs: Tabs,
    /// None while the host has the page covered, or is on another screen.
    place: Option<Place>,
    /// Tabs whose next visit was typed into the address bar.
    typed: HashSet<u32>,
    /// What its tabs are kept under past its window (session.rs); none for a window of the browser's own.
    key: Option<String>,
    /// A PRIVATE WINDOW, with what sites were allowed in it: its pages share a session apart from every other's, which
    /// ends with the last of them, and nothing of it is kept, remembered or shown to an agent.
    private: Option<Permissions>,
}

/// What a page said of itself.
#[derive(Debug, Clone, PartialEq)]
enum Word {
    Address(String),
    Title(String),
    #[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
    Icon(String),
    Loading(bool),
    Steps {
        back: bool,
        forward: bool,
    },
    /// Its process died, and what it showed with it.
    #[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
    Crashed,
}

pub struct Browser {
    hosts: Mutex<HashMap<String, Host>>,
    history: Mutex<History>,
    session: Mutex<Session>,
    /// Which sites agents may work on (agent_access.rs).
    agents: Mutex<agent_access::Allowed>,
    /// What each site may use of this computer (permissions.rs), and what pages ask for now.
    permissions: Mutex<Permissions>,
    asks: Mutex<Asks>,
    extensions: Mutex<extensions::Extensions>,
    #[cfg(windows)]
    panel: Mutex<extensions::popup::Panel>,
    passwords: passwords::Passwords,
    /// Said each time a page says something of itself, for an agent that waits on one.
    heard: tokio::sync::watch::Sender<()>,
    next: AtomicU32,
    /// A save of the history and the session is on its way.
    saving: AtomicBool,
    /// The profile's folder: cookies, storage and cache, as the engine keeps them.
    profile: PathBuf,
}

impl Browser {
    pub fn load(app: &AppHandle) -> tauri::Result<Self> {
        let folder = app.path().app_local_data_dir()?.join("browser");
        std::fs::create_dir_all(&folder)?;
        // Where the person has been, and signed in: theirs alone to read.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o700))?;
        }
        Ok(Browser {
            hosts: Mutex::default(),
            history: Mutex::new(History::load(folder.join("history.json"))),
            session: Mutex::new(Session::load(folder.join("session.json"))),
            agents: Mutex::new(agent_access::Allowed::load(&folder.join("agents.json"))),
            permissions: Mutex::new(Permissions::load(folder.join("permissions.json"))),
            asks: Mutex::default(),
            extensions: Mutex::new(extensions::Extensions::load(folder.join("extensions"))),
            #[cfg(windows)]
            panel: Mutex::default(),
            passwords: passwords::Passwords::default(),
            heard: tokio::sync::watch::Sender::new(()),
            next: AtomicU32::new(1),
            saving: AtomicBool::new(false),
            profile: folder.join("profile"),
        })
    }

    fn hosts(&self) -> MutexGuard<'_, HashMap<String, Host>> {
        self.hosts.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn history(&self) -> MutexGuard<'_, History> {
        self.history.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn session(&self) -> MutexGuard<'_, Session> {
        self.session.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn agents(&self) -> MutexGuard<'_, agent_access::Allowed> {
        self.agents.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn permissions(&self) -> MutexGuard<'_, Permissions> {
        self.permissions
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    fn asks(&self) -> MutexGuard<'_, Asks> {
        self.asks.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn extensions(&self) -> MutexGuard<'_, extensions::Extensions> {
        self.extensions
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    fn id(&self) -> u32 {
        self.next.fetch_add(1, Ordering::Relaxed)
    }

    /// The host whose tab `id` is, and what `work` makes of it.
    fn with_host_of<T>(&self, id: u32, work: impl FnOnce(&str, &mut Host) -> T) -> Option<T> {
        self.hosts()
            .iter_mut()
            .find(|(_, host)| host.tabs.get(id).is_some())
            .map(|(label, host)| work(label, host))
    }
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct State {
    tabs: Vec<Tab>,
    active: Option<u32>,
    closed: Vec<Tab>,
    private: bool,
    /// What the page in front asks to use, until it is answered.
    asking: Option<Asking>,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
enum Ask {
    /// Put the keyboard in the address bar, its text selected.
    Address,
}

fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| {
            u64::try_from(since.as_millis()).unwrap_or(u64::MAX)
        })
}

/// `name` in `folder`, or with a number before its extension while that is taken. Pure but for `taken`.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn free_name(folder: &Path, name: &Path, taken: impl Fn(&Path) -> bool) -> PathBuf {
    // A name a site gave, never a path: `../../.bashrc` lands in Downloads as `.bashrc`.
    let name = Path::new(name.file_name().unwrap_or_else(|| "download".as_ref()));
    let stem = name
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    let extension = name
        .extension()
        .map(|extension| format!(".{}", extension.to_string_lossy()))
        .unwrap_or_default();
    std::iter::once(folder.join(name))
        .chain((1..).map(|count| folder.join(format!("{stem} ({count}){extension}"))))
        .find(|path| !taken(path))
        .unwrap_or_else(|| folder.join(name))
}

/* WHAT A HOST SHOWS. */

fn state_of(app: &AppHandle, label: &str) -> State {
    let browser = app.state::<Browser>();
    let state = browser
        .hosts()
        .get(label)
        .map_or_else(State::default, |host| State {
            tabs: host.tabs.list().to_vec(),
            active: host.tabs.active(),
            closed: host.tabs.closed(),
            private: host.private.is_some(),
            asking: None,
        });
    let asking = state.active.and_then(|tab| browser.asks().of(tab).cloned());
    State { asking, ..state }
}

fn tell(app: &AppHandle, label: &str) {
    let state = state_of(app, label);
    // The browser's own window is named after its page, as the taskbar and the window switcher show it.
    if let Some(window) = app.get_window(label).filter(|_| label.starts_with(WINDOW)) {
        let title = state
            .active
            .and_then(|id| state.tabs.iter().find(|tab| tab.id == id))
            .and_then(|tab| tab.title.as_deref())
            .map_or_else(|| NAME.to_string(), |title| format!("{title} - {NAME}"));
        let title = if state.private {
            format!("{title} (private)")
        } else {
            title
        };
        let _ = window.set_title(&title);
    }
    let _ = app.emit_to(EventTarget::webview(label), STATE_EVENT, state);
}

/// Every page of `label`'s as it should stand: the one in front built and drawn where the host leaves room, the others
/// out of sight. Webviews are made and moved on the main thread alone.
fn draw(app: &AppHandle, label: &str) {
    let (handle, label) = (app.clone(), label.to_string());
    let _ = app.run_on_main_thread(move || {
        let Some(host) = handle.get_webview(&label) else {
            return;
        };
        let browser = handle.state::<Browser>();
        let (tabs, active, place, session) = {
            let hosts = browser.hosts();
            let Some(held) = hosts.get(&label) else {
                return;
            };
            let session = if held.private.is_some() {
                // The pages that hold the private session now, which another joins.
                pages::Session::Private(
                    hosts
                        .values()
                        .filter(|host| host.private.is_some())
                        .flat_map(|host| host.tabs.list().iter().map(|tab| tab.id))
                        .collect(),
                )
            } else {
                pages::Session::Kept(browser.profile.clone())
            };
            (
                held.tabs.list().to_vec(),
                held.tabs.active(),
                held.place,
                session,
            )
        };
        // A face the frame is not showing keeps its tabs, out of sight with it.
        let place = place.filter(|_| crate::frame::drawn(&host));
        for tab in tabs.iter().filter(|tab| !tab.url.is_empty()) {
            let page = handle.get_webview(&pages::label(tab.id)).or_else(|| {
                let awake = !tab.crashed && (!tab.asleep || active == Some(tab.id));
                let url = address::page(&tab.url).filter(|_| awake)?;
                pages::build(&handle, &host, tab.id, url, &session)
                    .map_err(|error| eprintln!("intentic: a page could not be opened: {error}"))
                    .ok()
            });
            match (page, place) {
                (Some(page), Some(place)) if active == Some(tab.id) && !tab.crashed => {
                    pages::draw(&host, &page, place)
                }
                (Some(page), _) => {
                    let _ = page.hide();
                }
                (None, _) => {}
            }
        }
    });
}

fn changed(app: &AppHandle, label: &str) {
    draw(app, label);
    tell(app, label);
    save_soon(app);
}

/// Another face came up in the frame: its own pages with it, and the other's out of sight.
pub fn faces_changed(app: &AppHandle) {
    let Some(browser) = app.try_state::<Browser>() else {
        return;
    };
    let labels: Vec<String> = browser.hosts().keys().cloned().collect();
    for label in labels.iter().filter(|label| crate::frame::is_face(label)) {
        draw(app, label);
    }
}

/* WHAT A PAGE SAYS. */

fn hear(app: &AppHandle, id: u32, word: Word) {
    let browser = app.state::<Browser>();
    // The visit this word completes: a page that finished loading, or one that moved without loading.
    let mut visit = None;
    let mut titled = None;
    let mut stands = None;
    let told = browser.with_host_of(id, |label, host| {
        let typed = host.typed.contains(&id);
        let private = host.private.is_some();
        let tab = host.tabs.get_mut(id)?;
        let before = tab.clone();
        match word {
            // Blank is what an engine says before its first page and between two.
            Word::Address(url) if url.is_empty() || url == "about:blank" => {}
            Word::Address(url) => {
                if tab.url != url {
                    // The title and icon belong to the page that is leaving.
                    let same_site = site(&tab.url) == site(&url);
                    tab.url = url;
                    if !same_site {
                        tab.favicon = None;
                    }
                    if !tab.loading {
                        visit = Some((tab.url.clone(), typed));
                    }
                }
            }
            Word::Title(title) => {
                let title = title.trim().to_string();
                tab.title = (!title.is_empty()).then_some(title);
            }
            Word::Icon(icon) => tab.favicon = (!icon.is_empty()).then_some(icon),
            Word::Loading(loading) => {
                if tab.loading && !loading {
                    visit = Some((tab.url.clone(), typed));
                }
                tab.loading = loading;
                tab.crashed &= !loading;
            }
            Word::Crashed => (tab.crashed, tab.loading) = (true, false),
            Word::Steps { back, forward } => (tab.back, tab.forward) = (back, forward),
        }
        titled = tab.title.clone().map(|title| (tab.url.clone(), title));
        let moved = *tab != before;
        stands = (tab.url != before.url).then(|| tab.url.clone());
        if private {
            (visit, titled) = (None, None);
        }
        if visit.is_some() {
            host.typed.remove(&id);
        }
        moved.then(|| label.to_string())
    });
    {
        let mut history = browser.history();
        if let Some((url, typed)) = visit.filter(|(url, _)| address::web(url).is_some()) {
            history.visited(&url, typed, now());
        }
        if let Some((url, title)) = titled {
            history.titled(&url, &title);
        }
    }
    if let Some(page) = stands {
        permissions::moved(app, id, Some(&page));
    }
    save_soon(app);
    if let Some(label) = told.flatten() {
        tell(app, &label);
    }
    browser.heard.send_replace(());
}

/// The history and the tabs to their files a moment from now, once for everything said until then: a page may rewrite its
/// title many times a second, on the thread that draws every window.
fn save_soon(app: &AppHandle) {
    if app.state::<Browser>().saving.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        app.state::<Browser>().saving.store(false, Ordering::SeqCst);
        save(&app);
    });
}

fn save(app: &AppHandle) {
    let browser = app.state::<Browser>();
    let session = {
        let hosts = browser.hosts();
        let mut session = browser.session();
        let mut windows: Vec<(&String, Kept)> = Vec::new();
        for (label, host) in hosts.iter().filter(|(_, host)| host.private.is_none()) {
            match &host.key {
                Some(key) => session.keep(key, host.tabs.kept()),
                None => windows.extend(host.tabs.kept().map(|kept| (label, kept))),
            }
        }
        // In the order they were opened: labels count up.
        windows.sort_by_key(|(label, _)| (label.len(), label.as_str()));
        session.unsaved(windows.into_iter().map(|(_, kept)| kept).collect())
    };
    let history = browser.history().unsaved();
    for (what, unsaved) in [("tabs", session), ("history", history)] {
        if let Some((file, bytes)) = unsaved {
            if let Err(error) = history::save(&file, &bytes) {
                eprintln!("intentic: the browser's {what} could not be saved: {error}");
            }
        }
    }
}

/// The app is ending: what was said since the last save, with every window as it stands.
pub fn before_exit(app: &AppHandle) {
    if app.try_state::<Browser>().is_some() {
        save(app);
    }
}

/// The app is about to end by a road no exit handler may hear (update.rs `install`): its windows as they stand, to come
/// back at once where it starts itself `again`. Said a second time, with no, where the ending did not come.
pub fn before_update(app: &AppHandle, again: bool) {
    app.state::<Browser>().session().restarting = again;
    save(app);
}

/// A launch after such a restart: the browser's windows, back as they were.
pub fn resume(app: &AppHandle) {
    if std::mem::take(&mut app.state::<Browser>().session().restarting) {
        bring_back(app);
    }
}

/// The scheme and host of an address: what an icon belongs to. Pure.
fn site(address: &str) -> Option<(String, String)> {
    let url = tauri::Url::parse(address).ok()?;
    Some((url.scheme().to_string(), url.host_str()?.to_string()))
}

/// A page asked for a new tab (`target=_blank`, Ctrl+click): beside it, and in front where that page was.
fn opened_by_page(app: &AppHandle, opener: u32, url: &str) {
    let Some(url) = address::web(url) else {
        return;
    };
    let browser = app.state::<Browser>();
    let mut tab = Tab::new(browser.id(), url.as_str());
    let opened = browser.with_host_of(opener, |label, host| {
        let front = host.tabs.active() == Some(opener);
        tab.agent = host.tabs.get(opener).is_some_and(|opener| opener.agent);
        host.tabs.open_from(opener, tab, front);
        (label.to_string(), front)
    });
    if let Some((label, front)) = opened {
        changed(app, &label);
        if front {
            focus_page(app, &label);
        }
    }
}

/// A key pressed in tab `id`'s page: whether the browser took it.
fn pressed(app: &AppHandle, id: u32, key: Key, held: Held) -> bool {
    let Some(chord) = chord(key, held) else {
        return false;
    };
    // Off the engine's own event: what a chord does may close the very webview that raised it.
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let label = app
            .state::<Browser>()
            .with_host_of(id, |label, _| label.to_string());
        if let Some(label) = label {
            carry_out(&app, &label, chord);
        }
    });
    true
}

fn carry_out(app: &AppHandle, label: &str, chord: Chord) {
    let browser = app.state::<Browser>();
    let active = browser
        .hosts()
        .get(label)
        .and_then(|host| host.tabs.active());
    let act = match (chord, active) {
        (Chord::NewWindow, _) => return open_new_window(app, None),
        (Chord::PrivateWindow, _) => return open_window(app, None, true),
        (Chord::NewTab, _) => Act::Open { url: None },
        (Chord::ReopenTab, _) => Act::Reopen { id: None },
        (Chord::Address, _) => return ask_address(app, label),
        (Chord::Along(step), _) => match browser
            .hosts()
            .get(label)
            .and_then(|host| host.tabs.along(step))
        {
            Some(id) => Act::Select { id },
            None => return,
        },
        (Chord::Nth(digit), _) => match browser
            .hosts()
            .get(label)
            .and_then(|host| host.tabs.nth(digit))
        {
            Some(id) => Act::Select { id },
            None => return,
        },
        (Chord::CloseTab, Some(id)) => Act::Close { id },
        (Chord::Back, Some(id)) => Act::Back { id },
        (Chord::Forward, Some(id)) => Act::Forward { id },
        (Chord::Reload, Some(id)) => Act::Reload { id },
        (_, None) => return,
    };
    let new_tab = matches!(act, Act::Open { url: None });
    act_on(app, label, act);
    if new_tab {
        ask_address(app, label);
    }
}

fn ask_address(app: &AppHandle, label: &str) {
    if let Some(host) = app.get_webview(label) {
        let _ = host.set_focus();
    }
    let _ = app.emit_to(EventTarget::webview(label), ASK_EVENT, Ask::Address);
}

/* WHAT A HOST ASKS. */

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "do", rename_all = "camelCase")]
pub enum Act {
    /// A tab at the strip's end, in front: on `url`, or a new one.
    Open {
        url: Option<String>,
    },
    Close {
        id: u32,
    },
    Select {
        id: u32,
    },
    /// Typed, or picked, in the address bar.
    Navigate {
        id: u32,
        url: String,
    },
    Back {
        id: u32,
    },
    Forward {
        id: u32,
    },
    Reload {
        id: u32,
    },
    Stop {
        id: u32,
    },
    Move {
        id: u32,
        to: usize,
    },
    Pin {
        id: u32,
        pinned: bool,
    },
    /// A closed tab by the id it had, or the one closed last.
    Reopen {
        id: Option<u32>,
    },
}

fn act_on(app: &AppHandle, label: &str, act: Act) {
    // The keyboard goes to the page these bring to the front, as in every browser; a new tab's is the address bar's.
    let to_front = match &act {
        Act::Open { url } => url.is_some(),
        Act::Navigate { .. } | Act::Select { .. } | Act::Close { .. } | Act::Reopen { .. } => true,
        _ => false,
    };
    do_act(app, label, act);
    if to_front {
        focus_front(app, label);
    }
}

fn do_act(app: &AppHandle, label: &str, act: Act) {
    let browser = app.state::<Browser>();
    // What is done to the pages themselves, once the tabs are let go of: a page may speak (`hear`) as it is told something,
    // and the main thread, where it does, runs what it is handed at once when this is already it.
    let mut then: Vec<Box<dyn FnOnce() + Send>> = Vec::new();
    let mut to = |id: u32, work: Box<dyn FnOnce(&Webview) + Send>| {
        if let Some(page) = app.get_webview(&pages::label(id)) {
            then.push(Box::new(move || work(&page)));
        }
    };
    let step = |step: Step| -> Box<dyn FnOnce(&Webview) + Send> {
        Box::new(move |page| pages::step(page, step))
    };
    let mut emptied = false;
    let mut closed = None;
    let mut window_back = None;
    {
        let mut hosts = browser.hosts();
        let host = hosts.entry(label.to_string()).or_default();
        // A host acts on its own tabs alone.
        let own = |host: &Host, id: u32| host.tabs.get(id).is_some();
        match act {
            Act::Open { url } => {
                let url = url.as_deref().and_then(address::page);
                host.tabs.open(Tab::new(
                    browser.id(),
                    url.as_ref().map_or("", |url| url.as_str()),
                ));
            }
            Act::Reopen { id } => {
                if !host.tabs.reopen(id, browser.id()) && id.is_none() && host.private.is_none() {
                    // No tab of its own to bring back: the window closed last, as in any browser.
                    window_back = browser.session().reopen_window();
                }
            }
            Act::Select { id } => {
                host.tabs.select(id);
            }
            Act::Move { id, to } => host.tabs.move_to(id, to),
            Act::Pin { id, pinned } => host.tabs.pin(id, pinned),
            Act::Close { id } => {
                if host.tabs.close(id).is_some() {
                    host.typed.remove(&id);
                    closed = Some(id);
                    to(
                        id,
                        Box::new(|page| {
                            let _ = page.close();
                        }),
                    );
                    emptied = host.tabs.list().is_empty();
                }
            }
            Act::Navigate { id, url } => {
                let Some(url) = address::page(&url).filter(|_| own(host, id)) else {
                    return;
                };
                host.typed.insert(id);
                if let Some(tab) = host.tabs.get_mut(id) {
                    tab.loading = true;
                    tab.crashed = false;
                    // A new tab's first page is built on its address by `draw`; any other goes there itself.
                    tab.url = url.to_string();
                }
                to(
                    id,
                    Box::new(move |page| {
                        let _ = page.navigate(url);
                    }),
                );
            }
            Act::Back { id } if own(host, id) => to(id, step(Step::Back)),
            Act::Forward { id } if own(host, id) => to(id, step(Step::Forward)),
            Act::Reload { id } if own(host, id) => {
                // One whose webview went with its process is built again by `draw`, on the address it had.
                if let Some(tab) = host.tabs.get_mut(id) {
                    tab.loading |= std::mem::take(&mut tab.crashed);
                }
                to(id, step(Step::Reload));
            }
            Act::Stop { id } if own(host, id) => to(id, step(Step::Stop)),
            Act::Back { .. } | Act::Forward { .. } | Act::Reload { .. } | Act::Stop { .. } => {
                return
            }
        }
    }
    if let Some(id) = closed {
        permissions::moved(app, id, None);
        browser.passwords.forget(id);
    }
    for work in then {
        let _ = app.run_on_main_thread(work);
    }
    if let Some(kept) = window_back {
        return open_tabs(app, Tabs::restored(kept, || browser.id()));
    }
    // The last tab closed takes the browser's own window with it, as in any browser; This computer stays, on a new tab.
    if emptied && label.starts_with(WINDOW) {
        if let Some(window) = app.get_window(label) {
            let _ = window.close();
            return;
        }
    }
    changed(app, label);
}

/// The keyboard to the page in front, once it is drawn: asked after `draw` was, on the thread both run on.
fn focus_page(app: &AppHandle, label: &str) {
    let (handle, label) = (app.clone(), label.to_string());
    let _ = app.run_on_main_thread(move || {
        focus_drawn(&handle, &label);
    });
}

/// The same for a tab just brought to the front, whose address bar has the keyboard while it is a new one: left in the
/// page that went behind, the keys would go nowhere.
fn focus_front(app: &AppHandle, label: &str) {
    let (handle, label) = (app.clone(), label.to_string());
    let _ = app.run_on_main_thread(move || {
        if !focus_drawn(&handle, &label) {
            ask_address(&handle, &label);
        }
    });
}

/// Whether there was a page in front to give it to. On the main thread.
fn focus_drawn(app: &AppHandle, label: &str) -> bool {
    let page = app.get_webview(label).and_then(|host| page_in_front(&host));
    page.is_some_and(|page| page.set_focus().is_ok())
}

/// Follows a host's window once, so its pages go when it does, and its tabs are kept (session.rs).
fn follow(app: &AppHandle, host: &Webview) {
    let (handle, label) = (app.clone(), host.label().to_string());
    host.window().on_window_event(move |event| {
        if !matches!(event, WindowEvent::Destroyed) {
            return;
        }
        let browser = handle.state::<Browser>();
        let Some(gone) = browser.hosts().remove(&label) else {
            return;
        };
        for tab in gone.tabs.list() {
            permissions::moved(&handle, tab.id, None);
            browser.passwords.forget(tab.id);
        }
        match (gone.key, gone.tabs.kept()) {
            _ if gone.private.is_some() => {}
            (Some(key), kept) => browser.session().keep(&key, kept),
            (None, Some(kept)) => browser.session().closed_window(kept),
            (None, None) => {}
        }
        save_soon(&handle);
    });
}

/// What `label`'s tabs are kept under: the folder its window shows, or nothing for This computer itself. None for a window
/// of the browser's own, and for a document opened alone.
fn key_of(app: &AppHandle, label: &str) -> Option<String> {
    if label == crate::windows::HOME {
        return Some(String::new());
    }
    crate::local::folder_of(app, label).map(|folder| folder.to_string_lossy().into_owned())
}

fn host_of(browser: &Browser, key: Option<String>) -> Host {
    let kept = key
        .as_deref()
        .and_then(|key| browser.session().place(key).cloned());
    Host {
        tabs: kept.map_or_else(Tabs::default, |kept| Tabs::restored(kept, || browser.id())),
        key,
        ..Host::default()
    }
}

/// Whether `label` is a tab's page: a site's, never one of the app's own.
pub fn is_page(label: &str) -> bool {
    label.starts_with(pages::LABEL)
}

/// Whether a page may be a host: the app's own bundle in a window of the app's. A tab's page never is, and no capability
/// grants it these commands either.
fn may_host(label: &str) -> bool {
    crate::windows::is_local_window(label) || label.starts_with(WINDOW)
}

fn refused(webview: &Webview) -> Result<(), String> {
    may_host(webview.label())
        .then_some(())
        .ok_or_else(|| "This page has no browser.".to_string())
}

/// Makes `webview` a host if it is not one yet, with the tabs its place was left with.
fn hold(app: &AppHandle, webview: &Webview) {
    let new = {
        let browser = app.state::<Browser>();
        let mut hosts = browser.hosts();
        let new = !hosts.contains_key(webview.label());
        if new {
            let host = host_of(&browser, key_of(app, webview.label()));
            hosts.insert(webview.label().to_string(), host);
        }
        new
    };
    if new {
        follow(app, webview);
    }
}

/// The host's tabs, asked for as its page comes up.
#[tauri::command]
pub async fn browser_state(webview: Webview) -> Result<State, String> {
    refused(&webview)?;
    let app = webview.app_handle();
    hold(app, &webview);
    Ok(state_of(app, webview.label()))
}

#[tauri::command]
pub async fn browser_act(webview: Webview, act: Act) -> Result<(), String> {
    refused(&webview)?;
    act_on(webview.app_handle(), webview.label(), act);
    Ok(())
}

/// Where the page in front goes in the host's window; none while the host draws something of its own there.
#[tauri::command]
pub async fn browser_place(webview: Webview, place: Option<Place>) -> Result<(), String> {
    refused(&webview)?;
    let app = webview.app_handle();
    let place = place.filter(|place| place.width >= 1.0 && place.height >= 1.0);
    let moved = app
        .state::<Browser>()
        .hosts()
        .get_mut(webview.label())
        .is_some_and(|host| std::mem::replace(&mut host.place, place) != place);
    if moved {
        draw(app, webview.label());
    }
    Ok(())
}

fn page_in_front(webview: &Webview) -> Option<Webview> {
    let app = webview.app_handle();
    let active = app
        .state::<Browser>()
        .hosts()
        .get(webview.label())
        .and_then(|host| host.tabs.active())?;
    app.get_webview(&pages::label(active))
}

/// The page in front as it looks now (pages.rs `picture`), as image bytes; empty where there is none.
#[tauri::command]
pub async fn browser_picture(webview: Webview) -> Result<tauri::ipc::Response, String> {
    refused(&webview)?;
    let picture = match page_in_front(&webview) {
        Some(page) => pages::picture(&page).await,
        None => None,
    };
    Ok(tauri::ipc::Response::new(picture.unwrap_or_default()))
}

/// The keyboard to the page in front.
#[tauri::command]
pub async fn browser_focus_page(webview: Webview) -> Result<(), String> {
    refused(&webview)?;
    focus_page(webview.app_handle(), webview.label());
    Ok(())
}

#[tauri::command]
pub async fn browser_history(webview: Webview, since: Option<String>) -> Result<Answer, String> {
    refused(&webview)?;
    Ok(webview
        .app_handle()
        .state::<Browser>()
        .history()
        .answer(since.as_deref(), now()))
}

#[tauri::command]
pub async fn browser_forget(webview: Webview, what: Forget) -> Result<usize, String> {
    refused(&webview)?;
    let app = webview.app_handle();
    let removed = app.state::<Browser>().history().forget(&what);
    save_soon(app);
    Ok(removed)
}

/// The bookmarks as the editor keeps them (the contract's schemas/bookmark-tree.ts), which this file only holds: their shape
/// and their rules are the editor's, the same as for a sandbox's browser.
#[tauri::command]
pub async fn browser_bookmarks(webview: Webview) -> Result<serde_json::Value, String> {
    refused(&webview)?;
    match std::fs::read(bookmarks_file(webview.app_handle())) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map_err(|error| format!("The bookmarks could not be read: {error}")),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(serde_json::json!([])),
        Err(error) => Err(format!("The bookmarks could not be read: {error}")),
    }
}

#[tauri::command]
pub async fn browser_keep_bookmarks(
    webview: Webview,
    nodes: Vec<serde_json::Value>,
) -> Result<(), String> {
    refused(&webview)?;
    let app = webview.app_handle();
    let bytes = serde_json::to_vec(&nodes).map_err(|error| error.to_string())?;
    history::save(&bookmarks_file(app), &bytes)
        .map_err(|error| format!("The bookmarks could not be saved: {error}"))?;
    let labels: Vec<String> = app.state::<Browser>().hosts().keys().cloned().collect();
    for label in labels {
        let _ = app.emit_to(EventTarget::webview(label), BOOKMARKS_EVENT, ());
    }
    Ok(())
}

fn bookmarks_file(app: &AppHandle) -> PathBuf {
    app.state::<Browser>()
        .profile
        .with_file_name("bookmarks.json")
}

/// A search engine's suggestions for `q`, fetched here because the app's page may ask no site anything. The answer as it
/// came: the editor reads both shapes engines answer in.
#[tauri::command]
pub async fn browser_suggest(webview: Webview, url: String) -> Result<String, String> {
    refused(&webview)?;
    let url = address::web(&url)
        .filter(|url| {
            url.scheme() == "https"
                && url
                    .host_str()
                    .is_some_and(|host| SUGGESTERS.contains(&host))
        })
        .ok_or_else(|| "Not a search engine's suggestions.".to_string())?;
    crate::tls::install_provider();
    let said = |error: reqwest::Error| error.to_string();
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_millis(1500))
        .redirect(reqwest::redirect::Policy::none())
        // Bing answers nothing to a request that does not look like a browser's.
        .user_agent("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36")
        .build()
        .map_err(said)?
        .get(url)
        .send()
        .await
        .map_err(said)?
        .text()
        .await
        .map_err(said)
}

const SUGGESTERS: [&str; 5] = [
    "search.brave.com",
    "suggestqueries.google.com",
    "duckduckgo.com",
    "www.bing.com",
    "kagi.com",
];

/// A window of the browser's own, from its menu or Ctrl+N; a private one, or Ctrl+Shift+N.
#[tauri::command]
pub async fn browser_window(
    webview: Webview,
    url: Option<String>,
    private: bool,
) -> Result<(), String> {
    refused(&webview)?;
    let (app, url) = (webview.app_handle(), url.as_deref().and_then(address::web));
    if private {
        // Alone: the windows the last run left are not what somebody opening a private one asked to see.
        open_window(app, url, true);
    } else {
        open_new_window(app, url);
    }
    Ok(())
}

/// What the site in front may use of this computer, as it was decided.
#[tauri::command]
pub async fn browser_permissions(webview: Webview) -> Result<Vec<permissions::Decided>, String> {
    refused(&webview)?;
    let app = webview.app_handle();
    let page = address_in_front(app, webview.label()).unwrap_or_default();
    Ok(permissions::of(app, webview.label(), &page))
}

/// Decides one of them; with no setting, the site asks again.
#[tauri::command]
pub async fn browser_permit(
    webview: Webview,
    permission: Permission,
    setting: Option<Setting>,
) -> Result<(), String> {
    refused(&webview)?;
    let app = webview.app_handle();
    let page = address_in_front(app, webview.label()).ok_or("There is no page in front.")?;
    permissions::set(app, webview.label(), &page, permission, setting)
}

/// The person's answer to what a page asked (`State::asking`).
#[tauri::command]
pub async fn browser_answer(webview: Webview, id: u32, reply: Reply) -> Result<(), String> {
    refused(&webview)?;
    permissions::reply(webview.app_handle(), webview.label(), id, reply)
}

/// Everything the site in front keeps here, its sign-in with it, and what it was allowed; then its page again.
#[tauri::command]
pub async fn browser_clear_site(webview: Webview) -> Result<(), String> {
    refused(&webview)?;
    let app = webview.app_handle();
    let gone = || "There is no page in front.".to_string();
    let page = page_in_front(&webview).ok_or_else(gone)?;
    let site = address_in_front(app, webview.label())
        .and_then(|page| address::origin(&page))
        .ok_or_else(gone)?;
    permissions::clear(app, webview.label(), &site)?;
    pages::clear(&page, &site).await?;
    let _ = app.run_on_main_thread(move || pages::step(&page, Step::Reload));
    Ok(())
}

/// The extensions added here; none at all where this system's engine runs none.
#[tauri::command]
pub async fn browser_extensions(
    webview: Webview,
) -> Result<Option<Vec<extensions::Shown>>, String> {
    refused(&webview)?;
    Ok(extensions::list(webview.app_handle()))
}

/// What a store's extension is and what it reaches, for the person to agree to.
#[tauri::command]
pub async fn browser_extension_offer(
    webview: Webview,
    store: extensions::Store,
    id: String,
) -> Result<extensions::Shown, String> {
    refused(&webview)?;
    extensions::offer(webview.app_handle(), store, &id).await
}

#[tauri::command]
pub async fn browser_extension_add(
    webview: Webview,
    store: extensions::Store,
    id: String,
    version: String,
) -> Result<(), String> {
    refused(&webview)?;
    extensions::add(webview.app_handle(), store, &id, &version).await
}

#[tauri::command]
pub async fn browser_extension_turn(webview: Webview, id: String, on: bool) -> Result<(), String> {
    refused(&webview)?;
    extensions::turn(webview.app_handle(), &id, on).await
}

#[tauri::command]
pub async fn browser_extension_remove(webview: Webview, id: String) -> Result<(), String> {
    refused(&webview)?;
    extensions::remove(webview.app_handle(), &id).await
}

/// An extension's settings in a tab of their own, or the page its button opens in a panel under that button, `at` this
/// place in the host.
#[tauri::command]
pub async fn browser_extension_open(
    webview: Webview,
    id: String,
    settings: bool,
    at: Option<Place>,
) -> Result<(), String> {
    refused(&webview)?;
    let app = webview.app_handle();
    let url = extensions::page_of(app, &id, settings).ok_or("That extension has no such page.")?;
    #[cfg(windows)]
    if let (false, Some(at), Some(url)) = (settings, at, address::page(&url)) {
        extensions::popup::open(app, &webview, id, url, at);
        return Ok(());
    }
    #[cfg(not(windows))]
    let _ = at;
    act_on(app, webview.label(), Act::Open { url: Some(url) });
    Ok(())
}

/// Passwords, which keeps what is signed in with here, in the app's own window: on what it holds, or on bringing in what
/// another browser does.
#[tauri::command]
pub async fn browser_passwords(webview: Webview, bring_in: bool) -> Result<(), String> {
    refused(&webview)?;
    crate::keyring::show(webview.app_handle(), bring_in);
    Ok(())
}

fn address_in_front(app: &AppHandle, label: &str) -> Option<String> {
    let browser = app.state::<Browser>();
    let hosts = browser.hosts();
    let tabs = &hosts.get(label)?.tabs;
    tabs.get(tabs.active()?).map(|tab| tab.url.clone())
}

/// Which sites agents may work on, whether they are paused, the sandboxes theirs come from, and what they ask now.
#[tauri::command]
pub async fn browser_agents(webview: Webview) -> Result<agent_access::Shown, String> {
    refused(&webview)?;
    Ok(agent_access::shown(webview.app_handle()))
}

/// What agents may do on `site`'s pages; nothing, with no mode.
#[tauri::command]
pub async fn browser_allow_agents(
    webview: Webview,
    site: String,
    mode: Option<agent_access::Mode>,
) -> Result<(), String> {
    refused(&webview)?;
    agent_access::set(webview.app_handle(), &site, mode)
}

#[tauri::command]
pub async fn browser_pause_agents(webview: Webview, paused: bool) -> Result<(), String> {
    refused(&webview)?;
    agent_access::pause(webview.app_handle(), paused)
}

/// Whether links from other programs open here.
#[tauri::command]
pub async fn browser_default(webview: Webview) -> Result<bool, String> {
    refused(&webview)?;
    Ok(default_app::is_default())
}

/// The person's press on Make default: said to the system, which on Windows asks them in its own Settings.
#[tauri::command]
pub async fn browser_make_default(webview: Webview) -> Result<(), String> {
    refused(&webview)?;
    default_app::make_default(webview.app_handle())
}

/* THE BROWSER'S OWN WINDOW. */

/// The window a link from the system opens in: the browser's window used last, or a new one.
fn open_link(app: &AppHandle, url: tauri::Url) {
    let window = {
        let browser = app.state::<Browser>();
        let hosts = browser.hosts();
        // Never a private one: another program's link would show who opened it what is in there.
        let mut windows: Vec<&String> = hosts
            .iter()
            .filter(|(label, host)| label.starts_with(WINDOW) && host.private.is_none())
            .map(|(label, _)| label)
            .collect();
        // The newest: labels count up.
        windows.sort_by_key(|label| (label.len(), label.as_str().to_string()));
        windows.last().map(|label| (*label).clone())
    };
    let Some(label) = window else {
        return open_window(app, Some(url), false);
    };
    act_on(
        app,
        &label,
        Act::Open {
            url: Some(url.to_string()),
        },
    );
    if let Some(window) = app.get_window(&label) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn open_window(app: &AppHandle, url: Option<tauri::Url>, private: bool) {
    let mut tabs = Tabs::default();
    tabs.open(Tab::new(
        app.state::<Browser>().id(),
        url.as_ref().map_or("", |url| url.as_str()),
    ));
    open_host(
        app,
        Host {
            tabs,
            private: private.then(Permissions::default),
            ..Host::default()
        },
    );
}

/// A window asked for in the app: the first of a run comes with the windows the last one left.
fn open_new_window(app: &AppHandle, url: Option<tauri::Url>) {
    bring_back(app);
    open_window(app, url, false);
}

/// Whether the windows the last run left were brought back, each as it was.
fn bring_back(app: &AppHandle) -> bool {
    let browser = app.state::<Browser>();
    let left = browser.session().take_left();
    let any = !left.is_empty();
    for kept in left {
        open_tabs(app, Tabs::restored(kept, || browser.id()));
    }
    any
}

fn open_tabs(app: &AppHandle, tabs: Tabs) {
    open_host(
        app,
        Host {
            tabs,
            ..Host::default()
        },
    );
}

fn open_host(app: &AppHandle, host: Host) {
    open_host_and(app, host, |_| ());
}

/// Whether `label` is a window of the browser's own.
#[cfg(windows)]
pub fn is_window(label: &str) -> bool {
    label.starts_with(WINDOW)
}

/// Each of the browser's windows built again with its tabs, where it stood, and every page left behind closed: a page is
/// loaded when it is looked at (windows/rebuild.rs).
#[cfg(windows)]
pub fn rebuild(app: &AppHandle) {
    let browser = app.state::<Browser>();
    let own: Vec<(String, Host)> = {
        let mut hosts = browser.hosts();
        let labels: Vec<String> = hosts
            .keys()
            .filter(|label| is_window(label))
            .cloned()
            .collect();
        labels
            .into_iter()
            .filter_map(|label| hosts.remove(&label).map(|host| (label, host)))
            .collect()
    };
    // The faces keep their tabs, and a new page of the app's own would be drawn over the ones these left.
    let left: Vec<u32> = browser
        .hosts()
        .values()
        .flat_map(|host| host.tabs.list().iter().map(|tab| tab.id))
        .collect();
    for id in left {
        if let Some(page) = app.get_webview(&pages::label(id)) {
            let _ = page.close();
        }
    }
    for (label, gone) in own {
        for tab in gone.tabs.list() {
            permissions::moved(app, tab.id, None);
            browser.passwords.forget(tab.id);
        }
        let Some(old) = app.get_window(&label) else {
            continue;
        };
        let mut tabs = gone
            .tabs
            .kept()
            .map_or_else(Tabs::default, |kept| Tabs::restored(kept, || browser.id()));
        if tabs.list().is_empty() {
            tabs.open(Tab::new(browser.id(), ""));
        }
        let host = Host {
            tabs,
            private: gone.private,
            ..Host::default()
        };
        open_host_and(app, host, move |window| {
            crate::windows::rebuild::in_place_of(window, &old)
        });
    }
}

fn open_host_and(
    app: &AppHandle,
    host: Host,
    then: impl FnOnce(&tauri::WebviewWindow) + Send + 'static,
) {
    let browser = app.state::<Browser>();
    let label = format!("{WINDOW}{}", browser.id());
    browser.hosts().insert(label.clone(), host);
    // Off the caller's thread: a window built inside a webview's own event waits on itself on Windows.
    let handle = app.clone();
    std::thread::spawn(move || {
        match crate::windows::local_pages::show_browser_window(&handle, &label) {
            Ok(window) => {
                follow(&handle, window.as_ref());
                then(&window);
            }
            Err(error) => {
                eprintln!("intentic: {error}");
                handle.state::<Browser>().hosts().remove(&label);
            }
        }
    });
}

/// What a launch asks of the browser: nothing, a window, or a window on an address. Pure.
fn asked<I: IntoIterator<Item = String>>(args: I) -> Option<Option<tauri::Url>> {
    let mut args = args.into_iter().skip_while(|arg| arg != ARG);
    args.next()?;
    Some(args.next().as_deref().and_then(address::web))
}

/// A launch by the browser's own entry in the system, or a link the system opens with it: whether it was one.
pub fn open_args<I: IntoIterator<Item = String>>(app: &AppHandle, args: I) -> bool {
    let asked = asked(args);
    let back = asked.is_some() && bring_back(app);
    match asked {
        None => false,
        Some(None) => {
            if !back {
                open_window(app, None, false);
            }
            true
        }
        Some(Some(url)) => {
            open_link(app, url);
            true
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(ToString::to_string).collect()
    }

    #[test]
    fn a_place_covers_the_same_part_of_a_host_whatever_its_pixels() {
        let place = Place {
            x: 0.0,
            y: 83.0,
            width: 1344.0,
            height: 781.0,
            viewport: 1344.0,
        };
        // WebKitGTK at a desktop font size of 100 dpi: 1400 of the window's pixels show 1344 of the page's.
        let over = place.over(1400.0);
        assert_eq!(
            (over.x, over.y, over.width, over.y + over.height),
            (0.0, 86.0, 1400.0, 900.0)
        );
        assert_eq!(place.over(1344.0), place);
        // A host with no size yet is taken at its word.
        assert_eq!(
            (place.over(0.0).width, place.over(0.0).height),
            (1344.0, 781.0)
        );
    }

    #[test]
    fn a_launch_opens_the_browser_only_when_its_own_entry_started_it() {
        assert_eq!(asked(args(&["/home/me/notes.md"])), None);
        assert_eq!(asked(args(&["https://a.test/"])), None);
        assert_eq!(asked(args(&["--browser"])), Some(None));
        assert_eq!(
            asked(args(&["--browser", "https://a.test/x"])),
            Some(tauri::Url::parse("https://a.test/x").ok())
        );
        // The system hands over whatever a program asked it to open: only a web page is opened, anything else is a new tab.
        assert_eq!(
            asked(args(&["--browser", "file:///etc/passwd"])),
            Some(None)
        );
    }

    #[test]
    fn a_download_never_writes_over_a_file_or_leaves_the_folder() {
        let folder = Path::new("/d");
        let there = |taken: &'static [&'static str]| {
            move |path: &Path| taken.iter().any(|name| path == Path::new(name))
        };
        assert_eq!(
            free_name(folder, Path::new("a.pdf"), there(&[])),
            Path::new("/d/a.pdf")
        );
        assert_eq!(
            free_name(
                folder,
                Path::new("a.pdf"),
                there(&["/d/a.pdf", "/d/a (1).pdf"])
            ),
            Path::new("/d/a (2).pdf")
        );
        assert_eq!(
            free_name(folder, Path::new("../../.bashrc"), there(&[])),
            Path::new("/d/.bashrc")
        );
        assert_eq!(
            free_name(folder, Path::new(".."), there(&[])),
            Path::new("/d/download")
        );
    }

    #[test]
    fn only_the_apps_own_windows_hold_a_browser() {
        for label in ["home", "files-3", "browser-1"] {
            assert!(may_host(label), "{label}");
        }
        for label in ["workspace", "page-7", "link-page", "floating-chat"] {
            assert!(!may_host(label), "{label}");
        }
    }

    #[test]
    fn an_icon_stays_while_the_site_does() {
        assert_eq!(site("https://a.test/x"), site("https://a.test/y?z"));
        assert_ne!(site("https://a.test/"), site("http://a.test/"));
        assert_ne!(site("https://a.test/"), site("https://b.test/"));
    }
}
