//! INTENTIC BROWSER ON THIS COMPUTER (2026-12-22): web pages that run here, with the
//! person's own sign-ins, needing no sandbox, no account and no network of Intentic's.
//!
//! It is drawn in two places by one page of the editor's (the web's local/browser/LocalBrowser.vue): a window of its own
//! (`browser-<n>`, what the system opens a link in, and what Intentic OS starts with: screen.rs), and the Browser tile of
//! This computer (`home`, `files-<n>`). Each
//! such page is a HOST: it draws the strip, the address bar and the new tab, and says which rectangle it leaves for the
//! page in front. The app keeps the tabs, lays each one's webview over that rectangle (browser/pages.rs), and tells the
//! host what its tabs are at every change.

mod activity;
mod address;
mod afloat;
pub mod agent_access;
pub mod answers;
pub mod asking;
pub mod bar;
mod blocker;
mod by_site;
mod cookies;
mod default_app;
pub mod docking;
pub mod documents;
mod drops;
pub mod editor;
#[cfg(target_os = "linux")]
pub mod engine;
mod extensions;
mod history;
mod icons;
pub mod identity;
mod keys;
pub mod looks;
mod menu;
pub mod native;
pub mod own_window;
mod pages;
mod passwords;
mod permissions;
pub mod pinned;
pub mod pinned_apps;
mod reading;
mod rest;
pub mod sandboxes;
pub mod screen;
pub mod scripts;
pub mod send;
mod session;
mod stage;
mod stands;
mod tabs;
pub mod view;

use activity::Activity;
use history::{Answer, Forget, History};
use keys::{chord, leaves_a_sandbox, Chord, Held, Key};
use own_window::{Carried, Out};
use pages::Step;
use permissions::{Asking, Asks, Permission, Permissions, Reply, Setting};
use reading::Readings;
use serde::{Deserialize, Serialize};
use session::{Kept, Session};
use stage::{Cut, Front, Place, Stage};
use stands::Stands;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use tabs::{Drawn, Going, Tab, Tabs};
use tauri::{AppHandle, Manager, Webview, WindowEvent};
use view::View;

pub use crate::labels::{BROWSER as NAME, BROWSER_WINDOW as WINDOW};

/// The launch argument the browser's own entry in the system passes: open the browser, on the address after it if any.
pub const ARG: &str = "--browser";

const STATE_EVENT: &str = "browser://state";
const ASK_EVENT: &str = "browser://ask";
const BOOKMARKS_EVENT: &str = "browser://bookmarks";

#[derive(Default)]
struct Host {
    tabs: Tabs,
    /// Which of its pages is on screen, and where.
    stage: Stage,
    /// Tabs whose next visit was typed into the address bar.
    typed: HashSet<u32>,
    /// The keyboard was in the page when the window lost it, and goes back there with the window.
    #[cfg_attr(not(windows), allow(dead_code))]
    keys_in_page: bool,
    /// Its window does not have the keyboard: where it goes as the window comes back is not the person's doing.
    #[cfg_attr(not(windows), allow(dead_code))]
    behind: bool,
    /// What its tabs are kept under past its window (session.rs); none for a window of the browser's own.
    key: Option<String>,
    /// A PRIVATE WINDOW, with what sites were allowed in it: its pages share a session apart from every other's, which
    /// ends with the last of them, and nothing of it is kept, remembered or shown to an agent.
    private: Option<Permissions>,
    /// It is the window of one tab taken out of a strip (own_window.rs).
    out: Option<Out>,
}

impl Host {
    /// A window with one tab in it, on `url` or a new one.
    fn on_new_tab(browser: &Browser, url: Option<&tauri::Url>) -> Self {
        let mut tabs = Tabs::default();
        tabs.open(Tab::new(browser.id(), url.map_or("", |url| url.as_str())));
        Host {
            tabs,
            ..Host::default()
        }
    }

    /// The tab in front.
    fn tab(&self) -> Option<u32> {
        self.tabs.active()
    }

    /// The tab in front, where a site is what it shows: none of the editor's (tabs.rs `Drawn`).
    fn site(&self) -> Option<&Tab> {
        let front = self.tabs.get(self.tab()?);
        front.filter(|tab| tab.drawn.is_none())
    }

    /// Whether page `id` is in this window: one of its tabs' in a window of its own is that window's.
    fn has(&self, id: u32) -> bool {
        self.tabs.here().any(|tab| tab.id == id)
    }

    /// Whether it is kept with the strip it stands on, as a tab in a window of its own is.
    fn is_kept_there(&self) -> bool {
        self.out.as_ref().is_some_and(|out| out.home.is_some())
    }

    /// What is kept of it past its window.
    fn kept(&self, stands: &Stands) -> Option<Kept> {
        self.tabs.kept(stands)
    }

    /// A window as it was kept, its pages under ids of their own.
    fn restored(browser: &Browser, kept: Kept) -> Self {
        let mut tabs = tabs_of(browser, kept, true);
        // Every one of them in a window of its own: the strip they are on has something of its own too.
        if tabs.active().is_none() {
            tabs.open(Tab::new(browser.id(), ""));
        }
        Host {
            tabs,
            ..Host::default()
        }
    }
}

/// What a page said of itself.
#[derive(Debug, Clone, PartialEq)]
enum Word {
    Address(String),
    Title(String),
    #[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
    Icon(String),
    /// It set out for another address, which has not answered yet.
    Going(String),
    Loading(bool),
    #[cfg_attr(not(windows), allow(dead_code))]
    Steps {
        back: bool,
        forward: bool,
    },
    /// Its engine's list of where it has been, oldest first, and where in it the page is.
    #[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
    Stops {
        list: Vec<String>,
        at: usize,
    },
    /// Its process died, and what it showed with it.
    #[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
    Crashed,
    /// It is the Chrome Web Store, with no button that could be pressed here (extensions/store.rs).
    #[cfg_attr(not(windows), allow(dead_code))]
    BareStore,
}

pub struct Browser {
    hosts: Mutex<HashMap<String, Host>>,
    history: Mutex<History>,
    icons: Mutex<icons::Icons>,
    /// Which sites are shown in the dark (looks.rs).
    looks: Mutex<looks::Looks>,
    /// Which sites' adverts are kept out, and what knows one (blocker.rs).
    blocker: Mutex<blocker::Blocker>,
    session: Mutex<Session>,
    /// What each tab is without its page (stands.rs). Taken after the hosts where both are, never before.
    stands: Mutex<Stands>,
    /// What its tabs read as documents (reading.rs). Taken after the hosts and what the tabs are, never before.
    readings: Mutex<Readings>,
    /// Which sites agents may work on (agent_access.rs).
    agents: Mutex<agent_access::Allowed>,
    /// What they did here (activity.rs).
    activity: Mutex<Activity>,
    /// What each site may use of this computer (permissions.rs), and what pages ask for now.
    permissions: Mutex<Permissions>,
    asks: Mutex<Asks>,
    extensions: Mutex<extensions::Extensions>,
    #[cfg(windows)]
    panel: Mutex<extensions::popup::Panel>,
    passwords: passwords::Passwords,
    /// Tabs whose file is on its way to them (documents.rs).
    fetching: Mutex<HashSet<u32>>,
    #[cfg(target_os = "linux")]
    drag: Mutex<drops::Drag>,
    #[cfg(target_os = "linux")]
    engine: engine::Engine,
    /// What a page's right-click menu says (menu.rs), once a page of the editor's has said it.
    menu: Mutex<Option<menu::Words>>,
    /// Said each time a page says something of itself, for an agent that waits on one.
    heard: tokio::sync::watch::Sender<()>,
    /// The window under the pointer that is taking its tab out.
    carried: Mutex<Option<Carried>>,
    /// A window of a tab's own that the person moves, which may be on its way back to its strip.
    next: AtomicU32,
    /// A save of the history and the session is on its way.
    saving: AtomicBool,
    /// So is one of how far a page was read, which changes all the time and is written less often.
    saving_later: AtomicBool,
    /// Held from what is to be written being put together until it is: two at once would each write the file the other
    /// renames, or leave the older one there.
    writing: Mutex<()>,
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
        let base = app.state::<crate::state::AppState>().app_url();
        Ok(Browser {
            hosts: Mutex::default(),
            history: Mutex::new(History::load(folder.join("history.json"))),
            icons: Mutex::new(icons::Icons::load(folder.join("icons.json"))),
            looks: Mutex::new(looks::Looks::load(folder.join("looks.json"))),
            blocker: Mutex::new(blocker::Blocker::load(folder.join("blocker.json"))),
            session: Mutex::new(Session::load(folder.join("session.json"), |sandbox| {
                editor::address_of(&base, sandbox)
            })),
            stands: Mutex::default(),
            readings: Mutex::new(Readings::load(folder.join("reading"))),
            agents: Mutex::new(agent_access::Allowed::load(&folder.join("agents.json"))),
            activity: Mutex::new(Activity::load(folder.join("activity.json"))),
            permissions: Mutex::new(Permissions::load(folder.join("permissions.json"))),
            asks: Mutex::default(),
            extensions: Mutex::new(extensions::Extensions::load(folder.join("extensions"))),
            #[cfg(windows)]
            panel: Mutex::default(),
            passwords: passwords::Passwords::default(),
            fetching: Mutex::default(),
            #[cfg(target_os = "linux")]
            drag: Mutex::default(),
            #[cfg(target_os = "linux")]
            engine: engine::Engine::default(),
            menu: Mutex::default(),
            heard: tokio::sync::watch::Sender::new(()),
            carried: Mutex::default(),
            next: AtomicU32::new(1),
            saving: AtomicBool::new(false),
            saving_later: AtomicBool::new(false),
            writing: Mutex::default(),
            profile: folder.join("profile"),
        })
    }

    fn hosts(&self) -> MutexGuard<'_, HashMap<String, Host>> {
        self.hosts.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn history(&self) -> MutexGuard<'_, History> {
        self.history.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn icons(&self) -> MutexGuard<'_, icons::Icons> {
        self.icons.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn looks(&self) -> MutexGuard<'_, looks::Looks> {
        self.looks.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn blocker(&self) -> MutexGuard<'_, blocker::Blocker> {
        self.blocker.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn session(&self) -> MutexGuard<'_, Session> {
        self.session.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn stands(&self) -> MutexGuard<'_, Stands> {
        self.stands.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn readings(&self) -> MutexGuard<'_, Readings> {
        self.readings.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn agents(&self) -> MutexGuard<'_, agent_access::Allowed> {
        self.agents.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn activity(&self) -> MutexGuard<'_, Activity> {
        self.activity.lock().unwrap_or_else(PoisonError::into_inner)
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

    fn carried(&self) -> MutexGuard<'_, Option<Carried>> {
        self.carried.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn id(&self) -> u32 {
        self.next.fetch_add(1, Ordering::Relaxed)
    }

    /// The host whose tab `id` is, and what `work` makes of it.
    fn with_host_of<T>(&self, id: u32, work: impl FnOnce(&str, &mut Host) -> T) -> Option<T> {
        self.hosts()
            .iter_mut()
            .find(|(_, host)| host.has(id))
            .map(|(label, host)| work(label, host))
    }
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct State {
    tabs: Vec<Tab>,
    /// The tab in front.
    active: Option<u32>,
    /// The page on screen: what the host has in its place stays to be seen until it is.
    laid: Option<u32>,
    /// What the page in front comes on, where it is to be shown in the dark (looks.rs).
    ground: Option<&'static str>,
    closed: Vec<Tab>,
    private: bool,
    /// When a light site is shown in the dark.
    dark: looks::When,
    blocker: blocker::Shown,
    /// What the page in front asks to use, until it is answered.
    asking: Option<Asking>,
    /// This window has no strip: it is the one tab's in it.
    own: bool,
    /// This window is the screen of Intentic OS, whose bar its strip is.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    screen: bool,
    /// The windows of the apps that run on this computer.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    native: Vec<native::Native>,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
enum Ask {
    /// Put the keyboard in the address bar, its text selected.
    Address,
    History,
    /// Bookmark the page, or change how it is.
    Star,
    BookmarksBar,
}

fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| {
            u64::try_from(since.as_millis()).unwrap_or(u64::MAX)
        })
}

/// Where what a page hands over is put: the folder the person's system names, or the one every other calls it by.
#[cfg(target_os = "linux")]
fn downloads_folder(app: &AppHandle) -> Option<PathBuf> {
    let paths = app.path();
    let folder = paths
        .download_dir()
        .or_else(|_| paths.home_dir().map(|home| home.join("Downloads")))
        .ok()?;
    std::fs::create_dir_all(&folder).ok()?;
    Some(folder)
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
    let dark = browser.looks().when();
    let hosts = browser.hosts();
    let state = hosts.get(label).map_or_else(State::default, |host| State {
        tabs: host.tabs.list().to_vec(),
        active: host.tab(),
        laid: host.stage.shown(),
        closed: host.tabs.closed(),
        private: host.private.is_some(),
        dark,
        own: host.out.is_some(),
        screen: screen::is(label),
        // A private window says nothing of the person's sandboxes.
        native: if host.private.is_some() || host.out.is_some() {
            Vec::new()
        } else {
            native::open()
        },
        ..State::default()
    });
    drop(hosts);
    let asking = state.active.and_then(|tab| browser.asks().of(tab).cloned());
    let front = state.tabs.iter().find(|tab| Some(tab.id) == state.active);
    // As `Host::site`.
    let site = front.filter(|tab| tab.drawn.is_none());
    let blocker = browser.blocker().shown(
        site.map(|tab| tab.url.as_str()),
        state.private,
        blocker::tells(app, label),
    );
    let ground = site.and_then(|tab| looks::ground(app, &tab.url, state.private));
    State {
        asking,
        blocker,
        ground,
        ..state
    }
}

fn tell(app: &AppHandle, label: &str) {
    entitle(app, label);
    let state = state_of(app, label);
    view::say(app, label, STATE_EVENT, state);
    own_window::retell(app, label);
    // The dock says which of what is in it is open, and in front.
    if screen::is(label) {
        crate::seams::screen().tabs_changed(app);
    }
}

/// The browser's own window is named after its page, as the taskbar and the window switcher show it. The screen has neither
/// over it, and keeps the one name it is known to the compositor by, whatever a page calls itself (shell/places.rs).
fn entitle(app: &AppHandle, label: &str) {
    if !label.starts_with(WINDOW) {
        return;
    }
    if screen::is(label) {
        return view::entitle(app, label, NAME);
    }
    let browser = app.state::<Browser>();
    let (title, sandbox, private, own) = {
        let hosts = browser.hosts();
        let Some(host) = hosts.get(label) else {
            return;
        };
        let tab = host.tab().and_then(|id| host.tabs.get(id));
        // A sandbox goes by its name, and whatever is of one by its own.
        let sandbox = tab.filter(|tab| tab.drawn == Some(Drawn::Editor));
        (
            tab.and_then(|tab| tab.title.clone()),
            sandbox.and_then(|tab| tab.sandbox.clone()),
            host.private.is_some(),
            host.out.is_some(),
        )
    };
    let title = sandbox
        .and_then(|sandbox| editor::name_of(app, &sandbox))
        .or(title)
        .map_or_else(
            || NAME.to_string(),
            // A window of one thing is that thing's, as an app's own is.
            |title| {
                if own {
                    title
                } else {
                    format!("{title} - {NAME}")
                }
            },
        );
    let title = if private {
        format!("{title} (private)")
    } else {
        title
    };
    let title = if afloat::is_sought(label) {
        label.to_string()
    } else {
        title
    };
    view::entitle(app, label, &title);
}

/// Every page of `label`'s as it should stand: the one in front built and drawn where the host leaves room, the others
/// out of sight, one in the place of another only once it has something to show (browser/stage.rs). Webviews are made and
/// moved on the main thread alone.
fn draw(app: &AppHandle, label: &str) {
    let (handle, label) = (app.clone(), label.to_string());
    let _ = app.run_on_main_thread(move || {
        let Some(host) = view::of(&handle, &label) else {
            return;
        };
        let browser = handle.state::<Browser>();
        // A face the frame is not showing keeps its tabs, out of sight with it.
        let drawn = host.is_drawn();
        let (tabs, active, plan, place, cuts, session) = {
            let mut hosts = browser.hosts();
            let session = if hosts.get(&label).is_some_and(|held| held.private.is_some()) {
                // The pages that hold the private session now, which another joins.
                pages::Session::Private(
                    hosts
                        .values()
                        .filter(|host| host.private.is_some())
                        .flat_map(|host| host.tabs.here().map(|tab| tab.id))
                        .collect(),
                )
            } else {
                pages::Session::Kept(browser.profile.clone())
            };
            let Some(held) = hosts.get_mut(&label) else {
                return;
            };
            let active = held.tab();
            let front = match active.and_then(|id| held.tabs.get(id)) {
                Some(tab)
                    if !drawn || tab.crashed || tab.trouble.is_some() || tab.reading.is_some() =>
                {
                    Front::Nothing
                }
                Some(tab) if tab.url.is_empty() => Front::New,
                Some(tab) => Front::Page(tab.id),
                None => Front::Nothing,
            };
            let plan = held.stage.next(front);
            (
                held.tabs.here().cloned().collect::<Vec<_>>(),
                active,
                plan,
                held.stage.place(),
                held.stage.cuts().to_vec(),
                session,
            )
        };
        // One that comes from another window with all it shows is this one's from here on.
        let ours = |page: Option<View>| page.filter(|page| pages::rehost(&host, page));
        let lay = |id: u32, page: Option<View>| match (page, place, plan.lay) {
            (Some(page), Some(place), Some((front, seen))) if front == id => {
                pages::draw(&host, &page, place, &cuts, seen);
            }
            (Some(page), ..) if plan.keep != Some(id) => {
                page.hide();
            }
            _ => {}
        };
        for tab in tabs.iter().filter(|tab| !tab.url.is_empty()) {
            let is_front = active == Some(tab.id);
            if is_front && tab.reading.is_some_and(|reading| !reading.here) {
                reading::wants(&handle, tab.id);
            }
            let page = ours(view_of(&handle, tab.id)).or_else(|| {
                let rests = tab.asleep && (!is_front || tab.reading.is_some());
                if tab.crashed || tab.trouble.is_some() || rests {
                    return None;
                }
                rest::wakes(&handle, tab.id);
                if let Some(path) = address::file(&tab.url) {
                    let private = matches!(session, pages::Session::Private(_));
                    return documents::page(&handle, &host, tab.id, path, private, place);
                }
                let url = address::page(&tab.url)?;
                if tab.drawn.is_some() {
                    return editor::build(&handle, &host, tab.id, url, pages::size_at(place))
                        .map_err(|error| eprintln!("intentic: a page could not be opened: {error}"))
                        .ok();
                }
                let page = pages::build(&handle, &host, tab.id, url, &session, place)
                    .map_err(|error| eprintln!("intentic: a page could not be opened: {error}"))
                    .ok()?;
                if matches!(session, pages::Session::Kept(_)) {
                    scripts::page_up(&handle, &page, tab.id);
                }
                Some(page)
            });
            lay(tab.id, page);
        }
        rest::begin(&handle);
        for id in &plan.close {
            if let Some(page) = view_of(&handle, *id) {
                page.close();
            }
        }
        #[cfg(target_os = "linux")]
        if let View::Engine(_) = &host {
            // All at once: it is that side that puts one over another.
            engine::window::laid(&handle, &label, &plan, place, &cuts);
        }
        match plan.lay {
            Some((id, false)) if plan.ask => bring_up(&handle, id),
            None if plan.keep.is_some() => give_up_on_host(&handle, &label),
            _ => {}
        }
        // Only now, with the page where it is to be.
        let is_other = browser
            .hosts()
            .get_mut(&label)
            .is_some_and(|held| held.stage.turned_over());
        if is_other {
            tell(&handle, &label);
        }
        // In front of the others or behind them now, which is all it goes quiet by.
        for tab in tabs.iter().filter(|tab| tab.drawn.is_some()) {
            if let Some(page) = view::of(&handle, &editor::label(tab.id)) {
                crate::shown::tell_view(&page, false);
            }
        }
    });
}

/// What tab `id`'s page is drawn in, while it is.
fn view_of(app: &AppHandle, id: u32) -> Option<View> {
    [pages::label, documents::label, editor::label]
        .iter()
        .find_map(|label| view::of(app, &label(id)))
}

/// Tab `id` is gone, and all that was held for it.
fn forget(app: &AppHandle, id: u32) {
    permissions::moved(app, id, None);
    looks::page_gone(app, id);
    blocker::page_gone(app, id);
    documents::gone(app, id);
    editor::gone(app, id);
    app.state::<Browser>().passwords.forget(id);
}

/// How long the page before another stays up for it: a page that is there already takes a frame or two, and one still on its
/// way from its site is not waited for.
const HELD_UP: std::time::Duration = std::time::Duration::from_millis(150);

/// Asks a page that has come to the front to draw, and shows it once it has.
fn bring_up(app: &AppHandle, id: u32) {
    look(app, id, false);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(HELD_UP).await;
        let browser = app.state::<Browser>();
        let late = browser.with_host_of(id, |label, host| {
            host.stage.late(id).then(|| label.to_string())
        });
        if let Some(label) = late.flatten() {
            draw(&app, &label);
        }
    });
}

/// A page waited for is looked at: on screen once it has drawn, or `anyway` where it is read and has nothing to draw. One
/// that has not come from its site yet is looked at again when it has (`hear`).
fn look(app: &AppHandle, id: u32, anyway: bool) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let Some(page) = view_of(&app, id) else {
            return;
        };
        let drawn = if editor::is(page.label()) || documents::is(page.label()) {
            editor::has_drawn(&page).await;
            true
        } else {
            pages::has_drawn(&page).await
        };
        if drawn || anyway {
            let browser = app.state::<Browser>();
            let shown = browser.with_host_of(id, |label, host| {
                host.stage.drew(id).then(|| label.to_string())
            });
            if let Some(label) = shown.flatten() {
                draw(&app, &label);
            }
        }
    });
}

/// A host that never says it has drawn its new tab does not keep the page before it up.
fn give_up_on_host(app: &AppHandle, label: &str) {
    let (app, label) = (app.clone(), label.to_string());
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(HELD_UP * 3).await;
        let given_up = app
            .state::<Browser>()
            .hosts()
            .get_mut(&label)
            .is_some_and(|host| {
                let active = host.tab();
                let new = active
                    .and_then(|id| host.tabs.get(id))
                    .is_some_and(|tab| tab.url.is_empty());
                new && host.stage.said(None, Vec::new(), active, active)
            });
        if given_up {
            draw(&app, &label);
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
    let mut iconed = None;
    let mut stands = None;
    let mut waited = None;
    let mut moved_on = false;
    let arrived = match word {
        Word::Loading(loading) => Some(loading),
        _ => None,
    };
    let told = browser.with_host_of(id, |label, host| {
        let typed = host.typed.contains(&id);
        let private = host.private.is_some();
        // One that has no page is as it was let go of, whatever that says on its way out.
        let tab = host.tabs.get_mut(id).filter(|tab| !tab.asleep)?;
        // Of no site's, it is nowhere the person has been on the web, and has nothing to be asked of one.
        let is_own = tab.drawn.is_some();
        let before = tab.clone();
        match word {
            // Blank is what an engine says before its first page and between two.
            Word::Address(url) if url.is_empty() || url == "about:blank" => {}
            Word::Address(url) => {
                if tab.url != url {
                    // The title and icon belong to the page that is leaving.
                    let same_site = site(&tab.url) == site(&url);
                    if !stands::same(&tab.url, &url) {
                        // It says of itself anew whether it is one to read.
                        (tab.readable, tab.reading) = (false, None);
                        moved_on = !is_own;
                    }
                    tab.url = url;
                    if !same_site {
                        tab.favicon = None;
                        tab.bar.clear();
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
            Word::Going(url) => {
                tab.loading = true;
                tab.going = Some(Going { url, since: now() });
            }
            Word::Loading(loading) => {
                // Still going when it ends, it came to no page: a download, or an address that was refused.
                if tab.loading && !loading && tab.going.is_none() {
                    visit = Some((tab.url.clone(), typed));
                }
                tab.going = None;
                tab.loading = loading;
                tab.crashed &= !loading;
            }
            Word::Crashed => (tab.crashed, tab.loading, tab.going) = (true, false, None),
            Word::Steps { back, forward } => {
                let beyond = browser.stands().beyond(id);
                (tab.back, tab.forward) = (back || beyond.0, forward || beyond.1);
            }
            Word::Stops { list, at } => {
                (tab.back, tab.forward) = browser.stands().listed(id, list, at);
            }
            Word::BareStore => tab.bare_store = true,
        }
        titled = tab.title.clone().map(|title| (tab.url.clone(), title));
        iconed = (tab.favicon != before.favicon)
            .then(|| Some((tab.url.clone(), tab.favicon.clone()?)))
            .flatten();
        let moved = *tab != before;
        // The first page of a tab that waits to be seen, come from its site or read to its end.
        waited = match (host.stage.waits_for(id), arrived) {
            (true, Some(loading)) => Some(!loading),
            _ => None,
        };
        stands = (tab.url != before.url && !is_own).then(|| tab.url.clone());
        if private || is_own {
            (visit, titled, iconed) = (None, None, None);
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
    if let Some((url, icon)) = iconed {
        browser.icons().seen(&url, &icon);
    }
    if let Some(page) = stands {
        permissions::moved(app, id, Some(&page));
    }
    if moved_on {
        // One that moved without loading has its script in it already. Asked once this is over: where the app itself sent the
        // page on, the engine says so before that call returns, and until it does the page is not to be had by another.
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            looks::say_to(&app, id, "globalThis.intenticLooksReads?.();".into());
        });
    }
    if let Some(read) = waited {
        look(app, id, read);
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

/// The same for how far a page was read and what is being typed in it, which a crash may lose a moment of.
fn save_later(app: &AppHandle) {
    let browser = app.state::<Browser>();
    if browser.saving_later.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(15)).await;
        let browser = app.state::<Browser>();
        browser.saving_later.store(false, Ordering::SeqCst);
        save_soon(&app);
    });
}

fn save(app: &AppHandle) {
    let browser = app.state::<Browser>();
    let _writing = browser
        .writing
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    let (session, read) = {
        let hosts = browser.hosts();
        let mut stands = browser.stands();
        stands.keep(|id| hosts.values().any(|host| host.tabs.has(id)));
        browser.readings().keep(|id| stands.knows(id));
        let mut session = browser.session();
        let mut windows: Vec<(&String, Kept)> = Vec::new();
        for (label, host) in hosts
            .iter()
            .filter(|(_, host)| host.private.is_none() && !host.is_kept_there())
        {
            match &host.key {
                Some(key) => session.keep(key, host.kept(&stands)),
                None => windows.extend(host.kept(&stands).map(|kept| (label, kept))),
            }
        }
        // In the order they were opened: labels count up.
        windows.sort_by_key(|(label, _)| (label.len(), label.as_str()));
        let windows: Vec<Kept> = windows.into_iter().map(|(_, kept)| kept).collect();
        let mut read: HashSet<String> = HashSet::new();
        let open = windows.iter().flat_map(|kept| &kept.tabs);
        read.extend(open.filter_map(session::KeptTab::read));
        session.each_tab(|tab| read.extend(tab.read()));
        (session.unsaved(windows), read)
    };
    browser.readings().sweep(&read);
    let history = browser.history().unsaved();
    let activity = browser.activity().unsaved();
    let icons = browser.icons().unsaved();
    let scripts = app.state::<scripts::Scripts>().unsaved();
    let unsaved = [
        ("tabs", session),
        ("history", history),
        ("agents' activity", activity),
        ("icons", icons),
    ];
    let scripts = scripts.into_iter().map(|file| ("scripts", Some(file)));
    for (what, unsaved) in unsaved.into_iter().chain(scripts) {
        if let Some((file, bytes)) = unsaved {
            if let Err(error) = history::save(&file, &bytes) {
                eprintln!("intentic: the browser's {what} could not be saved: {error}");
                if what == "tabs" {
                    browser.session().not_saved();
                }
            }
        }
    }
}

/// The app is ending: what was said since the last save, with every window as it stands.
pub fn before_exit(app: &AppHandle) {
    if app.try_state::<Browser>().is_some() {
        save(app);
        screen::ends();
        #[cfg(target_os = "linux")]
        engine::end(app);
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

/// The words tab `id`'s right-click menu is made of, and whether its window is a private one.
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
fn menu_words(app: &AppHandle, id: u32) -> (Option<menu::Words>, bool) {
    let browser = app.state::<Browser>();
    let words = browser
        .menu
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clone();
    let private = browser
        .with_host_of(id, |_, host| host.private.is_some())
        .unwrap_or_default();
    (words, private)
}

/// A row of this browser's own was chosen in tab `id`'s menu.
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
fn chosen(app: &AppHandle, id: u32, does: menu::Does) {
    // Off the menu's own event: each of these builds a webview.
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        match does {
            menu::Does::Tab(url) => opened_from(&app, id, &url, false),
            menu::Does::Window { url, private: true } => {
                open_window(&app, address::web(&url), true);
            }
            menu::Does::Window { url, .. } => open_new_window(&app, address::web(&url)),
            menu::Does::Search(text) => {
                let text = if text.trim().is_empty() {
                    selected_in(&app, id).await
                } else {
                    text
                };
                if let (Some(words), false) = (menu_words(&app, id).0, text.trim().is_empty()) {
                    opened_from(&app, id, &menu::search(&words, &text), true);
                }
            }
        }
    });
}

/// What is selected in tab `id`'s page, asked of it.
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
async fn selected_in(app: &AppHandle, id: u32) -> String {
    let Some(page) = view_of(app, id) else {
        return String::new();
    };
    let (say, heard) = tokio::sync::oneshot::channel();
    pages::run(&page, "return String(getSelection());".into(), say);
    match tokio::time::timeout(std::time::Duration::from_secs(1), heard).await {
        Ok(Ok(Ok(text))) => text,
        _ => String::new(),
    }
}

/// A page asked for a new tab (`target=_blank`): beside it, and in front where that page was.
fn opened_by_page(app: &AppHandle, opener: u32, url: &str) {
    opened_from(app, opener, url, true);
}

/// Another tab from tab `opener`'s page, in front if `seen` and that page is.
fn opened_from(app: &AppHandle, opener: u32, url: &str, seen: bool) {
    let Some(url) = address::web(url) else {
        return;
    };
    let browser = app.state::<Browser>();
    let tab = Tab::new(browser.id(), url.as_str());
    // From a page in a window of its own, beside its place on its strip, and that is brought up with it.
    let strip = match own_window::strip_for(app, opener) {
        Some(Err(private)) => return open_window(app, Some(url), private),
        Some(Ok(strip)) => Some(strip),
        None => None,
    };
    let put = |host: &mut Host, front: bool| {
        let agent = host.tabs.get(opener).is_some_and(|opener| opener.agent);
        host.tabs.open_from(opener, Tab { agent, ..tab }, front);
        if front {
            host.stage.turned();
        }
    };
    let opened = match &strip {
        Some(strip) => browser.hosts().get_mut(strip).map(|host| {
            put(host, seen);
            (strip.clone(), seen)
        }),
        None => browser.with_host_of(opener, |label, host| {
            let front = seen && host.tab() == Some(opener);
            put(host, front);
            (label.to_string(), front)
        }),
    };
    if let Some((label, front)) = opened {
        changed(app, &label);
        if front && strip.is_some() {
            own_window::raise(app, &label);
        } else if front {
            focus_page(app, &label);
        }
    }
}

/// Whether `key`, pressed in page `id` for `chord`, is the browser's there: a sandbox has keys of its own (a terminal's, its
/// editor's), of which only those that leave it are taken, and a sandbox's key does nothing where there is no such sandbox.
fn is_taken(app: &AppHandle, id: u32, key: Key, chord: Chord) -> bool {
    let page = app.state::<Browser>().with_host_of(id, |label, host| {
        let is_site = host.tabs.get(id).is_some_and(|tab| tab.drawn.is_none());
        (label.to_string(), is_site)
    });
    match (page, chord) {
        (Some((label, _)), Chord::Sandbox(digit)) => editor::nth(app, &label, digit).is_some(),
        (Some((_, false)), chord) => leaves_a_sandbox(key, chord),
        (page, _) => page.is_some(),
    }
}

/// A key pressed in page `id`: whether the browser took it.
fn pressed(app: &AppHandle, id: u32, key: Key, held: Held) -> bool {
    let Some(chord) = chord(key, held).filter(|chord| is_taken(app, id, key, *chord)) else {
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
    let active = browser.hosts().get(label).and_then(Host::tab);
    let act = match (chord, active) {
        (Chord::NewWindow, _) => return open_new_window(app, None),
        (Chord::PrivateWindow, _) => return open_window(app, None, true),
        (Chord::NewTab, _) => Act::Open { url: None },
        (Chord::ReopenTab, _) => Act::Reopen { id: None },
        (Chord::Address, _) => return ask(app, label, Ask::Address),
        (Chord::History, _) => return ask(app, label, Ask::History),
        (Chord::Star, _) => return ask(app, label, Ask::Star),
        (Chord::BookmarksBar, _) => {
            // The page keeps the keyboard: nothing there is typed into.
            view::say(app, label, ASK_EVENT, Ask::BookmarksBar);
            return;
        }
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
        (Chord::Sandbox(digit), _) => match editor::nth(app, label, digit) {
            Some(id) => Act::Sandbox {
                path: editor::path_of(&id),
            },
            None => return,
        },
        (Chord::CloseTab, Some(id)) => Act::Close { id },
        (Chord::Read, Some(id)) => return reading::turn(app, id, None),
        (Chord::Dark, Some(_)) => {
            // A page that is no site's has nothing to turn, and nowhere to say so.
            let _ = looks::turn_site(app, label, None);
            return;
        }
        (Chord::Back, Some(id)) => Act::Back { id },
        (Chord::Forward, Some(id)) => Act::Forward { id },
        (Chord::Reload, Some(id)) => Act::Reload { id },
        (_, None) => return,
    };
    let new_tab = matches!(act, Act::Open { url: None });
    let done_in = act_on(app, label, act);
    if let Some(label) = done_in.filter(|_| new_tab) {
        ask(app, &label, Ask::Address);
    }
}

/// The host's own page is to show something it draws, and has the keyboard for it.
fn ask(app: &AppHandle, label: &str, what: Ask) {
    if let Some(host) = view::of(app, label) {
        host.set_focus();
    }
    view::say(app, label, ASK_EVENT, what);
}

/* WHAT A HOST ASKS. */

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "do", rename_all = "camelCase")]
pub enum Act {
    /// A tab at the strip's end, in front: on `url`, or a new one.
    Open {
        url: Option<String>,
    },
    /// The same beside tab `id`.
    #[serde(skip)]
    OpenFrom {
        id: u32,
        url: String,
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
    /// The same of one of the person's sandboxes, open here or not (pinned.rs).
    PinSandbox {
        sandbox: String,
        pinned: bool,
    },
    /// A closed tab by the id it had, or the one closed last.
    Reopen {
        id: Option<u32>,
    },
    /// The page read as a document, or as it is (reading.rs).
    Read {
        id: u32,
        on: bool,
    },
    /// A link of the document a tab is on.
    ReadLink {
        id: u32,
        url: String,
    },
    /// How far the document at `url` is read, and what it calls itself.
    ReadTo {
        id: u32,
        url: String,
        at: f64,
        title: Option<String>,
    },
    /// The tab on `path` of the editor's: a sandbox, a page of one, or a page of the person's own (editor.rs).
    Sandbox {
        path: String,
    },
    /// What tab `id`'s page has on the bar was pressed (bar.rs).
    Bar {
        id: u32,
        item: String,
    },
    /// A tab to a window of its own (own_window.rs).
    TakeOut {
        id: u32,
    },
    /// One back from its window, at this place of the tabs; the one whose window asks, with none said.
    PutBack {
        id: Option<u32>,
        to: Option<usize>,
    },
    /// The window of an app that runs on this computer (native.rs).
    RaiseNative {
        window: i64,
    },
    CloseNative {
        window: i64,
    },
    /// A sandbox put in this screen's dock, where the pointer that carried it was, or taken out of it (dock.rs).
    Dock {
        sandbox: String,
        on: bool,
    },
    /// One carried over the dock, at `x` of the screen's width; or none any more.
    OverDock {
        sandbox: Option<String>,
        x: f64,
    },
}

impl Act {
    /// Whether what it leaves in front is what was asked for.
    fn shows_something(&self) -> bool {
        matches!(
            self,
            Act::Open { .. } | Act::Select { .. } | Act::Reopen { .. } | Act::Sandbox { .. }
        )
    }
}

/// Does `act`, asked for in window `label`: the window it was done in, where that is one with a strip or its own.
fn act_on(app: &AppHandle, label: &str, act: Act) -> Option<String> {
    let label = own_window::done_in(app, label, &act)?;
    let label = label.as_str();
    match act {
        Act::TakeOut { id } => {
            own_window::take_out(app, label, id, None);
            return None;
        }
        Act::PutBack { id, to } => {
            own_window::put_back(app, &own_window::window_of(app, label, id), to);
            return None;
        }
        Act::Bar { id, item } if is_own(app, label, id) => {
            bar::press(app, label, id, &item);
        }
        Act::PinSandbox { sandbox, pinned } => {
            pinned::press(app, label, &sandbox, pinned);
            return None;
        }
        Act::RaiseNative { window } => {
            native::raise(window);
            return None;
        }
        Act::CloseNative { window } => {
            native::close(window);
            return None;
        }
        Act::Dock { sandbox, on } => {
            crate::seams::screen().dock(app, sandbox, on);
            return None;
        }
        Act::OverDock { sandbox, x } => {
            crate::seams::screen().over_dock(app, sandbox, x);
            return None;
        }
        Act::Read { id, on } if is_own(app, label, id) => reading::turn(app, id, Some(on)),
        Act::ReadLink { id, url } if is_own(app, label, id) => reading::follow(app, id, &url),
        Act::ReadTo { id, url, at, title } if is_own(app, label, id) => {
            reading::stands(app, id, &url, at, title.as_deref());
        }
        act => return turn_tabs(app, label, act),
    }
    None
}

/// Whether tab `id`'s page is in window `label`: a host acts on its own tabs alone.
fn is_own(app: &AppHandle, label: &str, id: u32) -> bool {
    let browser = app.state::<Browser>();
    let hosts = browser.hosts();
    let mut own = hosts
        .get(label)
        .into_iter()
        .flat_map(|host| host.tabs.here());
    own.any(|tab| tab.id == id)
}

/// What is done to the tabs themselves.
fn turn_tabs(app: &AppHandle, label: &str, act: Act) -> Option<String> {
    // The keyboard goes to the page these bring to the front, as in every browser; a new tab's is the address bar's.
    let to_front = match &act {
        Act::Open { url } => url.is_some(),
        Act::Navigate { .. }
        | Act::Select { .. }
        | Act::Close { .. }
        | Act::Reopen { .. }
        | Act::Sandbox { .. } => true,
        _ => false,
    };
    do_act(app, label, act);
    if to_front {
        focus_front(app, label);
    }
    Some(label.to_string())
}

/// `act` as it is to be done in window `label`, where an address of Intentic's own is the sandbox there, and a website typed
/// over one of those opens beside it: a sandbox is not left for a page, as it is not for a link out of it.
fn intentics(app: &AppHandle, label: &str, act: Act) -> Act {
    let path = match &act {
        Act::Open { url: Some(url) } | Act::Navigate { url, .. } => {
            address::web(url).and_then(|url| editor::path_in(app, label, &url))
        }
        _ => None,
    };
    if let Some(path) = path {
        return Act::Sandbox { path };
    }
    let browser = app.state::<Browser>();
    let hosts = browser.hosts();
    let is_drawn = |id: u32| {
        let tab = hosts.get(label).and_then(|host| host.tabs.get(id));
        tab.is_some_and(|tab| tab.drawn.is_some())
    };
    match act {
        Act::Navigate { id, url } if is_drawn(id) => Act::OpenFrom { id, url },
        act => act,
    }
}

fn do_act(app: &AppHandle, label: &str, act: Act) {
    let act = match intentics(app, label, act) {
        Act::Sandbox { path } => return editor::open(app, label, &path),
        act => act,
    };
    let browser = app.state::<Browser>();
    // What is done to the pages themselves, once the tabs are let go of: a page may speak (`hear`) as it is told something,
    // and the main thread, where it does, runs what it is handed at once when this is already it.
    let mut then: Vec<Box<dyn FnOnce() + Send>> = Vec::new();
    let mut to = |id: u32, work: Box<dyn FnOnce(&View) + Send>| {
        if let Some(page) = view_of(app, id) {
            then.push(Box::new(move || work(&page)));
        }
    };
    let step = |step: Step| -> Box<dyn FnOnce(&View) + Send> {
        Box::new(move |page| pages::step(page, step))
    };
    let is_forward = matches!(act, Act::Forward { .. });
    let mut emptied = false;
    let mut closed = None;
    // The tab goes on under another id.
    let mut renamed = None;
    let mut window_back = None;
    // A sandbox whose tab it was that was pinned, or let go: the person's choice wherever they sign in.
    let mut kept = None;
    {
        let mut hosts = browser.hosts();
        let host = hosts.entry(label.to_string()).or_default();
        let front = host.tab();
        // A host acts on its own tabs alone.
        let own = |host: &Host, id: u32| host.tabs.here().any(|tab| tab.id == id);
        match act {
            Act::Open { url } => {
                let url = url.as_deref().and_then(address::asked);
                host.tabs.open(Tab::new(
                    browser.id(),
                    url.as_ref().map_or("", |url| url.as_str()),
                ));
            }
            Act::OpenFrom { id, url } => {
                let Some(url) = address::asked(&url) else {
                    return;
                };
                let next = browser.id();
                host.typed.insert(next);
                let tab = Tab::new(next, url.as_str());
                host.tabs.open_from(id, tab, true);
            }
            Act::Reopen { id } => {
                let now = browser.id();
                let was = host.tabs.reopen(id, now);
                if let Some(was) = was {
                    browser.readings().goes_on_as(was, now);
                    if let Some(tab) = host.tabs.get_mut(now) {
                        let mut stands = browser.stands();
                        (tab.back, tab.forward) = if tab.drawn.is_some() {
                            // The editor finds its own way back to where it was, by its address.
                            stands.restored(now, &tab.url, stands::Kept::default())
                        } else {
                            stands.goes_on_as(was, now)
                        };
                    }
                }
                if was.is_none() && id.is_none() && host.private.is_none() {
                    // No tab of its own to bring back: the window closed last, as in any browser.
                    window_back = browser.session().reopen_window();
                }
            }
            Act::Select { id } => {
                host.tabs.select(id);
            }
            Act::Move { id, to } => host.tabs.move_to(id, to),
            Act::Pin { id, pinned } => {
                host.tabs.pin(id, pinned);
                let tab = host.tabs.get(id).filter(|_| host.private.is_none());
                kept = tab
                    .filter(|tab| tab.drawn == Some(Drawn::Editor))
                    .and_then(|tab| Some((tab.sandbox.clone()?, pinned)));
            }
            Act::Close { id } => {
                if host.tabs.close(id).is_some() {
                    host.typed.remove(&id);
                    closed = Some(id);
                    host.stage.closed(id);
                    emptied = host.tabs.here().next().is_none();
                    // There is always something on the screen.
                    if emptied && screen::is(label) {
                        host.tabs.open(Tab::new(browser.id(), ""));
                        emptied = false;
                    }
                }
            }
            Act::Navigate { id, url } => {
                let Some(url) = address::asked(&url).filter(|_| own(host, id)) else {
                    return;
                };
                let is_file = |address: &str| address::file(address).is_some();
                let from_file = host.tabs.get(id).is_some_and(|tab| is_file(&tab.url));
                let id = if from_file || is_file(url.as_str()) {
                    // A file's page is the app's own and a site's never is: the tab goes on under another.
                    let next = browser.id();
                    host.tabs.swap(id, Tab::new(next, url.as_str()));
                    host.typed.remove(&id);
                    host.stage.closed(id);
                    closed = Some(id);
                    renamed = Some((id, next));
                    next
                } else {
                    id
                };
                host.typed.insert(id);
                if let Some(tab) = host.tabs.get_mut(id) {
                    if tab.reading.take().is_some() && tab.asleep {
                        // The page its document was of is gone, and one is made on this.
                        (tab.back, tab.forward) = browser.stands().went(id, url.as_str());
                        tab.asleep = false;
                    }
                    tab.loading = true;
                    tab.crashed = false;
                    // A new tab's first page is built on its address by `draw`; any other goes there itself.
                    tab.url = url.to_string();
                }
                let private = host.private.is_some();
                to(
                    id,
                    Box::new(move |page| {
                        blocker::toward(page.app_handle(), id, private, url.as_str());
                        page.navigate(url);
                    }),
                );
            }
            Act::Back { id } | Act::Forward { id } if own(host, id) => {
                // Past the ends of what its page has been through, it was another page of this tab's.
                if browser.stands().past(id, is_forward).is_some() {
                    return rest::step_past(app, id, is_forward);
                }
                to(
                    id,
                    step(if is_forward {
                        Step::Forward
                    } else {
                        Step::Back
                    }),
                );
            }
            Act::Reload { id }
                if host
                    .tabs
                    .get(id)
                    .is_some_and(|tab| documents::starts_over(app, tab)) =>
            {
                let next = browser.id();
                let was = host.tabs.get(id).cloned().unwrap_or_default();
                let again = Tab {
                    title: was.title,
                    ..Tab::new(next, &was.url)
                };
                host.tabs.swap(id, again);
                host.stage.closed(id);
                closed = Some(id);
                renamed = Some((id, next));
            }
            Act::Reload { id }
                if own(host, id) && host.tabs.get(id).is_some_and(|tab| tab.reading.is_some()) =>
            {
                if let Some(tab) = host.tabs.get_mut(id) {
                    tab.reading = Some(browser.readings().again(id, &tab.url));
                }
            }
            Act::Reload { id } if own(host, id) => {
                // One whose webview went with its process is built again by `draw`, on the address it had.
                if let Some(tab) = host.tabs.get_mut(id) {
                    tab.loading |= std::mem::take(&mut tab.crashed);
                }
                to(id, step(Step::Reload));
            }
            Act::Stop { id } if own(host, id) => to(id, step(Step::Stop)),
            Act::Back { .. }
            | Act::Forward { .. }
            | Act::Reload { .. }
            | Act::Stop { .. }
            | Act::Bar { .. }
            | Act::TakeOut { .. }
            | Act::PutBack { .. }
            | Act::PinSandbox { .. }
            | Act::RaiseNative { .. }
            | Act::CloseNative { .. }
            | Act::Dock { .. }
            | Act::OverDock { .. }
            | Act::Read { .. }
            | Act::ReadLink { .. }
            | Act::ReadTo { .. }
            | Act::Sandbox { .. } => return,
        }
        if host.tab() != front {
            host.stage.turned();
        }
        if let Some((id, next)) = renamed {
            own_window::goes_on_as(&mut hosts, label, id, next);
        }
    }
    if let Some(id) = closed {
        forget(app, id);
    }
    for work in then {
        let _ = app.run_on_main_thread(work);
    }
    if let Some(kept) = window_back {
        return open_host(app, Host::restored(&browser, kept));
    }
    // The last tab closed takes the browser's own window with it, as in any browser; This computer stays, on a new tab.
    if emptied && label.starts_with(WINDOW) {
        return view::close_window(app, label);
    }
    changed(app, label);
    if let Some((sandbox, pinned)) = kept {
        pinned::keep(app, &sandbox, pinned);
    }
}

/// The keyboard to the page in front, once it is drawn: asked after `draw` was, on the thread both run on.
fn focus_page(app: &AppHandle, label: &str) {
    let label = label.to_string();
    apart(app, move |app| {
        focus_drawn(app, &label);
    });
}

/// `work` on the main thread, and never inside whatever that thread is at now, where Tauri would run it at once: moving the
/// keyboard raises the window's own events, and one raised while another is being heard waits for a lock its own thread
/// holds.
fn apart(app: &AppHandle, work: impl FnOnce(&AppHandle) + Send + 'static) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || work(&handle));
    });
}

/// The same for a tab just brought to the front, whose address bar has the keyboard while it is a new one: left in the
/// page that went behind, the keys would go nowhere.
fn focus_front(app: &AppHandle, label: &str) {
    let label = label.to_string();
    apart(app, move |app| {
        let is_tab = || {
            let browser = app.state::<Browser>();
            let hosts = browser.hosts();
            hosts.get(&label).is_some_and(|host| host.tab().is_some())
        };
        if !focus_drawn(app, &label) && is_tab() {
            ask(app, &label, Ask::Address);
        }
    });
}

/// Whether there was a page in front to give it to. On the main thread.
fn focus_drawn(app: &AppHandle, label: &str) -> bool {
    let page = view::of(app, label).and_then(|host| page_in_front(&host));
    page.is_some_and(|page| page.set_focus())
}

/// Follows a host's window once, so its pages go when it does, and its tabs are kept (session.rs); and on Windows, whose
/// child windows follow nothing by themselves, so the page in front is resized with it and has the keyboard back with it.
fn follow(app: &AppHandle, host: &Webview) {
    let (handle, label) = (app.clone(), host.label().to_string());
    menu::watch(app, host, None);
    drops::watch(app, host, drops::Onto::Host(label.clone()));
    #[cfg(windows)]
    pages::watch_keys(app, host);
    host.window().on_window_event(move |event| {
        #[cfg(windows)]
        follow_window(&handle, &label, event);
        own_window::heard(&handle, &label, event);
        if matches!(event, WindowEvent::Destroyed) {
            window_gone(&handle, &label);
        }
    });
}

/// `label`'s window is no more: nothing of its pages is left, and its tabs are kept.
fn window_gone(app: &AppHandle, label: &str) {
    let Some(gone) = let_go(app, label) else {
        return;
    };
    let browser = app.state::<Browser>();
    let kept = gone.kept(&browser.stands());
    if screen::is(label) {
        let left = kept.map(|kept| Host::restored(&browser, kept));
        let left = left.unwrap_or_else(|| Host::on_new_tab(&browser, None));
        return screen::gone(app, label, left);
    }
    match (gone.key, kept) {
        // Its tab is among the closed ones of the strip it stood on.
        _ if gone.private.is_some() || gone.out.is_some() => {}
        (Some(key), kept) => browser.session().keep(&key, kept),
        (None, Some(kept)) => browser.session().closed_window(kept),
        (None, None) => {}
    }
    save_soon(app);
}

/// Forgets the host in window `label`, and all that is held of its pages.
fn let_go(app: &AppHandle, label: &str) -> Option<Host> {
    let browser = app.state::<Browser>();
    // By itself: what follows asks for the hosts again.
    let gone = browser.hosts().remove(label);
    let mut gone = gone?;
    own_window::gone(app, label, &mut gone);
    forget_pages(app, &gone);
    Some(gone)
}

/// Nothing is held of the pages of `gone` any longer, whose window went.
fn forget_pages(app: &AppHandle, gone: &Host) {
    let browser = app.state::<Browser>();
    for tab in gone.tabs.list() {
        forget(app, tab.id);
    }
    if gone.private.is_some() && !browser.hosts().values().any(|host| host.private.is_some()) {
        browser.looks().private_gone();
        browser.blocker().private_gone();
    }
}

/// The engine's program ended, and these windows with it: each comes back as it stood, by whichever engine there is now.
/// Not a private one, of which nothing was kept.
#[cfg(target_os = "linux")]
fn came_down(app: &AppHandle, lost: &[String]) {
    let browser = app.state::<Browser>();
    let gone: Vec<(String, Host)> = {
        let mut hosts = browser.hosts();
        let gone = lost.iter().filter_map(|label| hosts.remove_entry(label));
        gone.collect()
    };
    for (label, gone) in &gone {
        afloat::forget(label);
        forget_pages(app, gone);
    }
    // A strip that is still there, being no window of the engine's, has its own windows again.
    let homes: HashSet<String> = gone
        .iter()
        .filter(|(_, gone)| gone.is_kept_there())
        .filter_map(|(_, gone)| gone.out.as_ref()?.home.clone())
        .filter(|home| browser.hosts().contains_key(home))
        .collect();
    for home in homes {
        own_window::restore(app, &home);
    }
    for (label, gone) in gone {
        // By itself: what is restored from it asks for the same.
        let kept = gone.kept(&browser.stands());
        match kept {
            // Opened again with the strip it stands on.
            _ if gone.private.is_some() || gone.is_kept_there() => {}
            kept if screen::is(&label) => {
                let left = kept.map(|kept| Host::restored(&browser, kept));
                let left = left.unwrap_or_else(|| Host::on_new_tab(&browser, None));
                screen::gone(app, &label, left);
            }
            Some(kept) => open_host(app, Host::restored(&browser, kept)),
            None => open_window(app, None, false),
        }
    }
}

/// Whether the system has `window` in front of every other.
#[cfg(windows)]
fn in_front(window: &tauri::Window) -> bool {
    use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
    // SAFETY: a plain question with no argument.
    window
        .hwnd()
        .is_ok_and(|own| own == unsafe { GetForegroundWindow() })
}

#[cfg(windows)]
fn follow_window(app: &AppHandle, label: &str, event: &WindowEvent) {
    let browser = app.state::<Browser>();
    match event {
        // Laid by the margins it had before the host has drawn itself again and said where it goes.
        WindowEvent::Resized(_) => {
            let Some(host) = app.get_webview(label) else {
                return;
            };
            let (width, height) = pages::size_of(&host);
            let moved = browser
                .hosts()
                .get_mut(label)
                .is_some_and(|host| host.stage.resized(width, height));
            if moved {
                draw(app, label);
            }
        }
        WindowEvent::Focused(front) => {
            // Tauri says this of the keyboard going from one webview of the window to another too, which leaves nothing to
            // give back: taken for a return, the page would be handed the keyboard again each time it had just got it.
            let behind = !front
                && app
                    .get_window(label)
                    .is_some_and(|window| !in_front(&window));
            let back = browser.hosts().get_mut(label).is_some_and(|host| {
                let was = std::mem::replace(&mut host.behind, behind);
                *front && was && host.keys_in_page
            });
            if back {
                focus_page(app, label);
            }
        }
        _ => {}
    }
}

/// The keyboard came to a host's own page, or to a tab's: which has it again when the window does. While the window is
/// not in front it is the system that moves it, and that says nothing.
#[cfg(windows)]
fn keys_came(app: &AppHandle, label: &str, in_page: bool) {
    if let Some(host) = app.state::<Browser>().hosts().get_mut(label) {
        if !host.behind {
            host.keys_in_page = in_page;
        }
    }
}

/// What `label`'s tabs are kept under: the folder its window shows, or nothing for This computer itself. None for a window
/// of the browser's own, and for a document opened alone.
fn key_of(app: &AppHandle, label: &str) -> Option<String> {
    if label == crate::windows::HOME {
        return Some(String::new());
    }
    crate::local::folder_of(app, label).map(|folder| folder.to_string_lossy().into_owned())
}

/// Tabs as they were kept, each with where it has been and how its page stood.
fn tabs_of(browser: &Browser, mut kept: Kept, out: bool) -> Tabs {
    let stood: Vec<stands::Kept> = kept
        .tabs
        .iter_mut()
        .map(|tab| std::mem::take(&mut tab.stands))
        .collect();
    let mut tabs = Tabs::restored(kept, out, || browser.id());
    let ids: Vec<u32> = tabs.list().iter().map(|tab| tab.id).collect();
    let mut stands = browser.stands();
    for (id, stood) in ids.into_iter().zip(stood) {
        if let Some(tab) = tabs.get_mut(id) {
            (tab.back, tab.forward) = stands.restored(id, &tab.url, stood);
            if let Some(reading) = tab.reading {
                browser.readings().begins(id, &tab.url, reading.at, None);
            }
        }
    }
    tabs
}

fn host_of(browser: &Browser, key: Option<String>) -> Host {
    let kept = key
        .as_deref()
        .and_then(|key| browser.session().place(key).cloned());
    Host {
        // This computer's own page comes up without anybody asking for windows: its tabs are all on its strip again.
        tabs: kept.map_or_else(Tabs::default, |kept| tabs_of(browser, kept, false)),
        key,
        ..Host::default()
    }
}

/// Whether a page may be a host: the app's own bundle in a window of the app's. A tab's page never is, and no capability
/// grants it these commands either.
fn may_host(label: &str) -> bool {
    crate::windows::is_local_window(label) || label.starts_with(WINDOW)
}

fn refused(webview: &View) -> Result<(), String> {
    may_host(webview.label())
        .then_some(())
        .ok_or_else(|| "This page has no browser.".to_string())
}

/// Makes `webview` a host if it is not one yet, with the tabs its place was left with.
fn hold(app: &AppHandle, webview: &View) {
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
    match webview {
        View::Webview(page) if new => follow(app, page),
        // The engine says itself when one of its windows goes (engine/window.rs).
        _ => {}
    }
}

/// The host's tabs, asked for as its page comes up.
#[tauri::command]
pub async fn browser_state(webview: View) -> Result<State, String> {
    refused(&webview)?;
    let app = webview.app_handle();
    let label = screen::strip_of(webview.label());
    if label == webview.label() {
        hold(app, &webview);
    }
    Ok(state_of(app, &label))
}

#[tauri::command]
pub async fn browser_act(webview: View, act: Act) -> Result<(), String> {
    refused(&webview)?;
    let app = webview.app_handle();
    let label = screen::strip_of(webview.label());
    // Pressed on the strip over This computer, what is opened or picked is gone to.
    let goes = label != webview.label() && act.shows_something();
    let new_tab = matches!(act, Act::Open { url: None });
    let done_in = act_on(app, &label, act);
    if let Some(label) = done_in.filter(|_| goes) {
        own_window::raise(app, &label);
        if new_tab {
            ask(app, &label, Ask::Address);
        }
    }
    Ok(())
}

/// Where the page in front goes in the host's window, and which parts of it something of the host's lies over; no place
/// while the host draws there itself, which it says of the tab it had in front as it drew.
#[tauri::command]
pub async fn browser_place(
    webview: View,
    place: Option<Place>,
    cuts: Vec<Cut>,
    tab: Option<u32>,
) -> Result<(), String> {
    refused(&webview)?;
    let app = webview.app_handle();
    let place = place.filter(|place| place.width >= 1.0 && place.height >= 1.0);
    let moved = app
        .state::<Browser>()
        .hosts()
        .get_mut(webview.label())
        .is_some_and(|host| {
            let front = host.tab();
            host.stage.said(place, cuts, tab, front)
        });
    if moved {
        draw(app, webview.label());
    }
    Ok(())
}

fn page_in_front(webview: &View) -> Option<View> {
    let app = webview.app_handle();
    let front = app
        .state::<Browser>()
        .hosts()
        .get(webview.label())
        .and_then(Host::tab)?;
    view_of(app, front)
}

/// The page in front as it looks now (pages.rs `picture`), as image bytes; empty where there is none.
#[tauri::command]
pub async fn browser_picture(webview: View) -> Result<tauri::ipc::Response, String> {
    refused(&webview)?;
    let picture = match page_in_front(&webview) {
        Some(page) => pages::picture(&page).await,
        None => None,
    };
    Ok(tauri::ipc::Response::new(picture.unwrap_or_default()))
}

/// The keyboard to the page in front.
#[tauri::command]
pub async fn browser_focus_page(webview: View) -> Result<(), String> {
    refused(&webview)?;
    focus_page(webview.app_handle(), webview.label());
    Ok(())
}

/// What tab `id`'s document is made of, where that has come (reading.rs).
#[tauri::command]
pub async fn browser_reading(webview: View, id: u32) -> Result<Option<reading::Source>, String> {
    refused(&webview)?;
    Ok(reading::shown(webview.app_handle(), webview.label(), id))
}

/// A picture of that document, as a `data:` address: asked of its site with no cookie, and none where it is not one.
#[tauri::command]
pub async fn browser_reading_picture(
    webview: View,
    id: u32,
    url: String,
) -> Result<Option<String>, String> {
    refused(&webview)?;
    Ok(reading::picture(webview.app_handle(), webview.label(), id, &url).await)
}

/// The tabs of the browser's other windows, for the address bar to find.
#[tauri::command]
pub async fn browser_elsewhere(webview: View) -> Result<Vec<Tab>, String> {
    refused(&webview)?;
    let browser = webview.app_handle().state::<Browser>();
    let there = own_window::elsewhere(&browser.hosts(), webview.label());
    Ok(there.into_iter().map(|(_, tab)| tab).collect())
}

#[tauri::command]
pub async fn browser_history(webview: View, since: Option<String>) -> Result<Answer, String> {
    refused(&webview)?;
    Ok(webview
        .app_handle()
        .state::<Browser>()
        .history()
        .answer(since.as_deref(), now()))
}

#[tauri::command]
pub async fn browser_forget(webview: View, what: Forget) -> Result<usize, String> {
    refused(&webview)?;
    let app = webview.app_handle();
    let browser = app.state::<Browser>();
    let (gone, sites) = {
        let mut history = browser.history();
        (history.forget(&what), history.sites())
    };
    browser.icons().keep(&sites);
    // Nor is there a way back to it in any tab, whether its window is open or not.
    let all = what == Forget::All;
    let is_gone = |url: &str| all || gone.contains(url);
    {
        let mut hosts = browser.hosts();
        let mut stands = browser.stands();
        stands.forget(is_gone);
        for host in hosts.values_mut() {
            host.tabs.each(|tab| {
                if let Some(ways) = stands.ways(tab.id) {
                    (tab.back, tab.forward) = ways;
                }
            });
        }
    }
    let mut session = browser.session();
    session.each_tab(|tab| tab.stands.forget(&is_gone));
    drop(session);
    let labels: Vec<String> = browser.hosts().keys().cloned().collect();
    for label in labels {
        tell(app, &label);
    }
    save_soon(app);
    Ok(gone.len())
}

/// What a page's right-click menu says from now on: the editor's page knows the reader's language and search engine.
#[tauri::command]
pub async fn browser_menu_words(webview: View, words: menu::Words) -> Result<(), String> {
    refused(&webview)?;
    let app = webview.app_handle();
    *app.state::<Browser>()
        .menu
        .lock()
        .unwrap_or_else(PoisonError::into_inner) = Some(words);
    Ok(())
}

/// The icon of each site in the history, as a page draws it.
#[tauri::command]
pub async fn browser_icons(webview: View) -> Result<HashMap<String, String>, String> {
    refused(&webview)?;
    Ok(webview.app_handle().state::<Browser>().icons().all())
}

/// The bookmarks as the editor keeps them (the contract's schemas/bookmark-tree.ts), which this file only holds: their shape
/// and their rules are the editor's, the same as for a sandbox's browser.
#[tauri::command]
pub async fn browser_bookmarks(webview: View) -> Result<serde_json::Value, String> {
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
    webview: View,
    nodes: Vec<serde_json::Value>,
) -> Result<(), String> {
    refused(&webview)?;
    let app = webview.app_handle();
    let bytes = serde_json::to_vec(&nodes).map_err(|error| error.to_string())?;
    history::save(&bookmarks_file(app), &bytes)
        .map_err(|error| format!("The bookmarks could not be saved: {error}"))?;
    let labels: Vec<String> = app.state::<Browser>().hosts().keys().cloned().collect();
    for label in labels {
        view::say(app, &label, BOOKMARKS_EVENT, ());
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
pub async fn browser_suggest(webview: View, url: String) -> Result<String, String> {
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
    webview: View,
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

/// When light sites are shown in the dark, for all nothing was said of.
#[tauri::command]
pub async fn browser_dark(webview: View, when: looks::When) -> Result<(), String> {
    refused(&webview)?;
    looks::choose(webview.app_handle(), when)
}

/// Shows the site in front in the dark, or as it was made; with neither, the other of what it is.
#[tauri::command]
pub async fn browser_dark_site(webview: View, on: Option<bool>) -> Result<(), String> {
    refused(&webview)?;
    looks::turn_site(webview.app_handle(), webview.label(), on)
}

/// Keeps adverts and trackers out, on every site nothing was said of; cookie notices with them; and is `strict` with what
/// a site learns, or not.
#[tauri::command]
pub async fn browser_blocker(
    webview: View,
    on: bool,
    notices: bool,
    strict: Option<bool>,
) -> Result<(), String> {
    refused(&webview)?;
    blocker::choose(webview.app_handle(), webview.label(), on, notices, strict)
}

/// Keeps them out of the site in front, or lets it have them.
#[tauri::command]
pub async fn browser_blocker_site(webview: View, on: bool) -> Result<(), String> {
    refused(&webview)?;
    blocker::choose_site(webview.app_handle(), webview.label(), on)
}

/// What the site in front may use of this computer, as it was decided.
#[tauri::command]
pub async fn browser_permissions(webview: View) -> Result<Vec<permissions::Decided>, String> {
    refused(&webview)?;
    let app = webview.app_handle();
    let page = address_in_front(app, webview.label()).unwrap_or_default();
    Ok(permissions::of(app, webview.label(), &page))
}

/// Decides one of them; with no setting, the site asks again.
#[tauri::command]
pub async fn browser_permit(
    webview: View,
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
pub async fn browser_answer(webview: View, id: u32, reply: Reply) -> Result<(), String> {
    refused(&webview)?;
    permissions::reply(webview.app_handle(), webview.label(), id, reply)
}

/// Everything the site in front keeps here, its sign-in with it, and what it was allowed; then its page again.
#[tauri::command]
pub async fn browser_clear_site(webview: View) -> Result<(), String> {
    refused(&webview)?;
    let app = webview.app_handle();
    let gone = || "There is no page in front.".to_string();
    let page = page_in_front(&webview)
        .filter(|page| crate::labels::is_site(page.label()))
        .ok_or_else(gone)?;
    let site = address_in_front(app, webview.label())
        .and_then(|page| address::origin(&page))
        .ok_or_else(gone)?;
    permissions::clear(app, webview.label(), &site)?;
    {
        let browser = app.state::<Browser>();
        let is_of_site = |page: &str| address::origin(page).as_deref() == Some(site.as_str());
        browser.stands().cleared(is_of_site);
        browser
            .session()
            .each_tab(|tab| tab.stands.cleared(&tab.url, &is_of_site));
    }
    pages::clear(&page, &site).await?;
    let _ = app.run_on_main_thread(move || pages::step(&page, Step::Reload));
    Ok(())
}

/// The extensions added here; none at all where this system's engine runs none.
#[tauri::command]
pub async fn browser_extensions(webview: View) -> Result<Option<Vec<extensions::Shown>>, String> {
    refused(&webview)?;
    Ok(extensions::list(webview.app_handle()))
}

/// What a store's extension is and what it reaches, for the person to agree to.
#[tauri::command]
pub async fn browser_extension_offer(
    webview: View,
    store: extensions::Store,
    id: String,
) -> Result<extensions::Shown, String> {
    refused(&webview)?;
    extensions::offer(webview.app_handle(), store, &id).await
}

#[tauri::command]
pub async fn browser_extension_add(
    webview: View,
    store: extensions::Store,
    id: String,
    version: String,
) -> Result<(), String> {
    refused(&webview)?;
    extensions::add(webview.app_handle(), store, &id, &version).await
}

#[tauri::command]
pub async fn browser_extension_turn(webview: View, id: String, on: bool) -> Result<(), String> {
    refused(&webview)?;
    extensions::turn(webview.app_handle(), &id, on).await
}

#[tauri::command]
pub async fn browser_extension_remove(webview: View, id: String) -> Result<(), String> {
    refused(&webview)?;
    extensions::remove(webview.app_handle(), &id).await
}

/// An extension's settings in a tab of their own, or the page its button opens in a panel under that button, `at` this
/// place in the host.
#[tauri::command]
pub async fn browser_extension_open(
    webview: View,
    id: String,
    settings: bool,
    at: Option<Place>,
) -> Result<(), String> {
    refused(&webview)?;
    extensions::open(webview.app_handle(), &webview, &id, settings, at).await
}

/// Passwords, which keeps what is signed in with here, in the app's own window: on what it holds, or on bringing in what
/// another browser does.
#[tauri::command]
pub async fn browser_passwords(webview: View, bring_in: bool) -> Result<(), String> {
    refused(&webview)?;
    crate::keyring::show(webview.app_handle(), bring_in);
    Ok(())
}

/// The address of the site in front.
fn address_in_front(app: &AppHandle, label: &str) -> Option<String> {
    let browser = app.state::<Browser>();
    let hosts = browser.hosts();
    hosts.get(label)?.site().map(|tab| tab.url.clone())
}

/// Which sites agents may work on, whether they are paused, the sandboxes theirs come from, and what they ask now.
#[tauri::command]
pub async fn browser_agents(webview: View) -> Result<agent_access::Shown, String> {
    refused(&webview)?;
    Ok(agent_access::shown(webview.app_handle()))
}

/// What agents may do on `site`'s pages; nothing, with no mode.
#[tauri::command]
pub async fn browser_allow_agents(
    webview: View,
    site: String,
    mode: Option<agent_access::Mode>,
) -> Result<(), String> {
    refused(&webview)?;
    agent_access::set(webview.app_handle(), &site, mode)
}

#[tauri::command]
pub async fn browser_pause_agents(webview: View, paused: bool) -> Result<(), String> {
    refused(&webview)?;
    agent_access::pause(webview.app_handle(), paused)
}

/// A script's code, for the person to read: of question `ask` with what it would take the place of, or of the installed
/// `script`.
#[derive(Debug, Serialize)]
pub struct Code {
    source: String,
    previous: Option<String>,
}

#[tauri::command]
pub async fn browser_script_code(
    webview: View,
    ask: Option<u32>,
    script: Option<String>,
) -> Result<Code, String> {
    refused(&webview)?;
    let app = webview.app_handle();
    let code = match (ask, script) {
        (Some(ask), _) => asking::code_asked(app, ask).map(|(source, replaces)| Code {
            source,
            previous: replaces.and_then(|id| scripts::source(app, &id)),
        }),
        (None, Some(id)) => scripts::source(app, &id).map(|source| Code {
            source,
            previous: None,
        }),
        (None, None) => None,
    };
    code.ok_or_else(|| "That script is gone.".to_string())
}

#[tauri::command]
pub async fn browser_script_turn(webview: View, id: String, on: bool) -> Result<(), String> {
    refused(&webview)?;
    scripts::turn(webview.app_handle(), &id, on, scripts::By::Person)
}

#[tauri::command]
pub async fn browser_script_remove(webview: View, id: String) -> Result<(), String> {
    refused(&webview)?;
    scripts::remove(webview.app_handle(), &id)
}

/// Forgets what agents did here.
#[tauri::command]
pub async fn browser_clear_agent_activity(webview: View) -> Result<(), String> {
    refused(&webview)?;
    let app = webview.app_handle();
    app.state::<Browser>().activity().clear();
    save_soon(app);
    agent_access::tell(app);
    Ok(())
}

/// Whether links from other programs open here.
#[tauri::command]
pub async fn browser_default(webview: View) -> Result<bool, String> {
    refused(&webview)?;
    // On Intentic OS there is no other to choose.
    Ok(crate::machine::kiosk() || default_app::is_default())
}

/// The person's press on Make default: said to the system, which on Windows asks them in its own Settings.
#[tauri::command]
pub async fn browser_make_default(webview: View) -> Result<(), String> {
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
            .filter(|(label, host)| {
                label.starts_with(WINDOW) && host.private.is_none() && host.out.is_none()
            })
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
    own_window::raise(app, &label);
}

fn open_window(app: &AppHandle, url: Option<tauri::Url>, private: bool) {
    let host = Host::on_new_tab(&app.state::<Browser>(), url.as_ref());
    open_host(
        app,
        Host {
            private: private.then(Permissions::default),
            ..host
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
        open_host(app, Host::restored(&browser, kept));
    }
    any
}

fn open_host(app: &AppHandle, host: Host) {
    open_host_and(app, host, |_| ());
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
            .filter(|label| crate::labels::is_browser_window(label))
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
        if let Some(page) = view_of(app, id) {
            page.close();
        }
    }
    for (label, gone) in own {
        for tab in gone.tabs.here() {
            forget(app, tab.id);
        }
        // Built again from the strip it stands on, which keeps where it was.
        if gone.is_kept_there() {
            if let Some(old) = app.get_window(&label) {
                let _ = old.destroy();
            }
            continue;
        }
        let Some(old) = app.get_window(&label) else {
            continue;
        };
        // By itself: what is restored from it asks for the same.
        let kept = gone.kept(&browser.stands());
        let mut host = kept.map_or_else(Host::default, |kept| Host::restored(&browser, kept));
        host.private = gone.private;
        if host.tab().is_none() {
            host.tabs.open(Tab::new(browser.id(), ""));
        }
        let own = app.clone();
        open_host_and(app, host, move |label| {
            if let Some(window) = own.get_webview_window(label) {
                crate::windows::rebuild::in_place_of(&window, &old);
            }
        });
    }
}

fn open_host_and(app: &AppHandle, host: Host, then: impl FnOnce(&str) + Send + 'static) {
    let label = format!("{WINDOW}{}", app.state::<Browser>().id());
    open_host_as(app, label, host, then);
}

fn open_host_as(
    app: &AppHandle,
    label: String,
    host: Host,
    then: impl FnOnce(&str) + Send + 'static,
) {
    let frame = host.out.as_ref().map(|out| out.frame);
    app.state::<Browser>().hosts().insert(label.clone(), host);
    own_window::take_on(app, &label);
    build_host(app, label, frame, move |app, label| {
        if screen::is(label) {
            screen::comes_up(app, label);
        } else if !own_window::comes_afloat(app, label) {
            view::reveal(app, label);
        }
        then(label);
        own_window::restore(app, label);
    });
}

/// The window of host `label`, one with a strip or, at `frame`, one of a single thing's; `then` once it is there, not on
/// screen yet, off the main thread. A host whose window cannot be made is none.
fn build_host(
    app: &AppHandle,
    label: String,
    frame: Option<session::Frame>,
    then: impl FnOnce(&AppHandle, &str) + Send + 'static,
) {
    // Off the caller's thread: a window built inside a webview's own event waits on itself on Windows.
    let app = app.clone();
    std::thread::spawn(move || {
        #[cfg(target_os = "linux")]
        if engine::is_up(&app) {
            engine::window::open(&app, &label, frame);
            return host_is_up(&app, &label, frame, then);
        }
        match crate::windows::local_pages::build_browser_window(
            &app,
            &label,
            frame,
            own_window::LEAST,
        ) {
            Ok(window) => {
                identity::put(&window.as_ref().window());
                follow(&app, window.as_ref());
                host_is_up(&app, &label, frame, then);
            }
            Err(error) => {
                eprintln!("intentic: {error}");
                app.state::<Browser>().hosts().remove(&label);
                screen::failed(&label);
            }
        }
    });
}

/// The window of host `label` is there, at `frame` where it is one of a single thing's.
fn host_is_up(
    app: &AppHandle,
    label: &str,
    frame: Option<session::Frame>,
    then: impl FnOnce(&AppHandle, &str),
) {
    // Until its page says where the bar over it ends. Asked of the window before the hosts are held: the main thread
    // answers, and may be waiting for them.
    let place = frame.map(|frame| {
        let scale = view::scale(app, label);
        own_window::first_place(
            f64::from(frame.width) / scale,
            f64::from(frame.height) / scale,
        )
    });
    if let (Some(place), Some(host)) = (place, app.state::<Browser>().hosts().get_mut(label)) {
        let front = host.tab();
        host.stage.said(Some(place), Vec::new(), front, front);
    }
    then(app, label);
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
    if crate::machine::kiosk() {
        match &asked {
            None => return false,
            Some(None) => screen::show(app),
            Some(Some(url)) => screen::open_page(app, url),
        }
        return true;
    }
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
