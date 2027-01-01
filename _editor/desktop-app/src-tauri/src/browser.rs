//! INTENTIC BROWSER ON THIS COMPUTER (2026-12-22): web pages that run here, with the
//! person's own sign-ins, needing no sandbox, no account and no network of Intentic's.
//!
//! It is drawn in two places by one page of the editor's (the web's local/browser/LocalBrowser.vue): a window of its own
//! (`browser-<n>`, what the system opens a link in, and what Intentic OS starts with: screen.rs), and the Browser tile of
//! This computer (`home`, `files-<n>`). Each
//! such page is a HOST: it draws the strip, the address bar and the new tab, and says which rectangle it leaves for the
//! page in front. The app keeps the tabs, lays each one's webview over that rectangle (browser/pages.rs), and tells the
//! host what its tabs are at every change.

pub mod accounts;
mod activity;
mod address;
pub mod agent_access;
pub mod answers;
pub mod asking;
pub mod bar;
mod blocker;
mod busy;
mod by_site;
mod cookies;
#[cfg(target_os = "linux")]
pub mod default_app;
pub mod documents;
pub mod downloads;
mod drops;
pub mod editor;
#[cfg(target_os = "linux")]
pub mod engine;
mod extensions;
mod fetching;
mod find;
mod fold;
mod hidden;
mod history;
mod icons;
mod keys;
mod logins;
pub mod looks;
mod menu;
mod moving;
pub mod own_folders;
mod pages;
mod passwords;
mod permissions;
pub mod pinned;
pub mod pinned_apps;
mod pinned_site;
pub mod playing;
pub mod printing;
pub mod programs;
mod reading;
mod rest;
mod room;
pub mod sandboxes;
pub mod screen;
pub mod scripts;
pub mod send;
mod session;
#[cfg(target_os = "linux")]
pub mod shots;
mod small;
mod stage;
mod stands;
mod tabs;
pub mod translate;
pub mod view;

use activity::Activity;
use find::Way;
use history::{Forget, History};
use keys::{chord, leaves_a_sandbox, Chord, Held, Key};
use moving::Pointer;
use pages::Step;
use permissions::{Asking, Asks, Permission, Permissions, Reply, Setting};
use reading::Readings;
use serde::{Deserialize, Serialize};
use session::{Kept, Session};
use stage::{Cut, Front, Place, RoomPlace, Stage};
use stands::Stands;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Instant;
pub use tabs::Program;
use tabs::{Drawn, Going, Side, Tab, Tabs};
use tauri::{AppHandle, Manager, Webview, WindowEvent};
use view::View;

pub use crate::labels::BROWSER_WINDOW as WINDOW;

/// Whose the browser is, to the person: it is part of the app, never a program beside it. In its windows' titles and in
/// Passwords' list of browsers.
const APP: &str = "Intentic";
/// How large a page is that nobody made larger or smaller, in hundredths.
const AS_MADE: u32 = 100;

/// What the browser is called inside the app: the tray's row, and a window with no page in front.
pub const NAME: &str = "Browser";

/// The launch argument that opens the browser, on the address after it if any: Intentic OS's way to open a link, and that
/// of a computer whose default browser this was made while the app offered it (default_app.rs).
pub const ARG: &str = "--browser";

const STATE_EVENT: &str = "browser://state";
const ASK_EVENT: &str = "browser://ask";

#[derive(Default)]
struct Host {
    tabs: Tabs,
    /// Which of its pages is on screen, and where.
    stage: Stage,
    /// Where the person talks to their assistant, on a strip of Intentic OS's (room.rs).
    room: Option<room::Room>,
    /// Tabs whose next visit was typed into the address bar.
    typed: HashSet<u32>,
    /// When the page a tab is on came, until that is in the history.
    came: HashMap<u32, u64>,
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

    /// The account the tab in front is signed in with, which what opens from there is as well.
    fn account(&self) -> Option<u32> {
        self.tabs.get(self.tab()?)?.account
    }

    /// The tab in front, where a site is what it shows (tabs.rs `is_site`).
    fn site(&self) -> Option<&Tab> {
        self.tabs.get(self.tab()?).filter(|tab| tab.is_site())
    }

    /// The tabs in front, left to right: that one, or the split it is in.
    fn front(&self) -> Vec<u32> {
        self.tabs.panes().into_iter().map(|(id, _)| id).collect()
    }

    /// Whether tab `id` is one of those.
    fn shows(&self, id: u32) -> bool {
        self.front().contains(&id)
    }

    /// Whether page `id` is in this window: a tab's, or the assistant's, which is none.
    fn has(&self, id: u32) -> bool {
        self.tabs.get(id).is_some() || self.room_page() == Some(id)
    }

    /// The visit the page of tab `id` is, once it is one: as it is there in whole, or was stayed on for as long as it takes
    /// to be one. A page on the way to another, and an address a page rewrites as it is moved about in, is none.
    fn visit(&mut self, id: u32, now: u64, is_whole: bool) -> Option<Visit> {
        let at = *self.came.get(&id)?;
        if !is_whole && now.saturating_sub(at) < VISIT_MS {
            return None;
        }
        self.came.remove(&id);
        let tab = self.tabs.get(id)?;
        // Of no site's, it is nowhere the person has been on the web, and one known to do harm is not kept, to be offered
        // again as they type.
        let is_kept = self.private.is_none() && tab.drawn.is_none() && !tab.dangerous;
        if !is_kept || address::web(&tab.url).is_none() {
            return None;
        }
        Some(Visit {
            typed: self.typed.remove(&id),
            url: tab.url.clone(),
            title: tab.title.clone(),
            at,
        })
    }

    /// What is kept of it past its window.
    fn kept(&self, stands: &Stands) -> Option<Kept> {
        self.tabs.kept(stands)
    }

    /// A window as it was kept, its pages under ids of their own.
    fn restored(browser: &Browser, kept: Kept) -> Self {
        let tabs = tabs_of(browser, kept);
        if tabs.list().is_empty() {
            return Host::on_new_tab(browser, None);
        }
        Host {
            tabs,
            ..Host::default()
        }
    }
}

/// How long a page is stayed on to have been gone to, where it never came in whole: one with a picture still on its way, or
/// a feed that always has something to load, was looked at all the same.
const VISIT_MS: u64 = 1000;

/// A page the person went to, for the history.
#[derive(Debug, Clone, PartialEq)]
struct Visit {
    url: String,
    title: Option<String>,
    typed: bool,
    at: u64,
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
    /// Whether anybody on the way could have read or changed the page, for all that its address says.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    Unproven(bool),
    /// Whether it is of a site known to do harm (engine/dangers.rs), as its page or as the warning in its place.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    Dangerous(bool),
    /// How large it is, in hundredths of what it was made.
    #[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
    Zoom(u32),
}

pub struct Browser {
    hosts: Mutex<HashMap<String, Host>>,
    history: Mutex<History>,
    icons: Mutex<icons::Icons>,
    /// Which sites are shown in the dark (looks.rs).
    looks: Mutex<looks::Looks>,
    /// Which sites' adverts are kept out, and what knows one (blocker.rs).
    blocker: Mutex<blocker::Blocker>,
    /// What the person took out of sites' pages by hand (hidden.rs). Taken after the hosts, never before.
    hidden: Mutex<hidden::Hidden>,
    /// Where the bar is folded (fold.rs). Taken after the hosts, never before.
    folds: Mutex<fold::Folds>,
    session: Mutex<Session>,
    /// The person's other accounts (accounts.rs). Taken after the hosts, never before.
    accounts: Mutex<accounts::Accounts>,
    /// What each tab is without its page (stands.rs). Taken after the hosts where both are, never before.
    stands: Mutex<Stands>,
    /// What its tabs read as documents (reading.rs). Taken after the hosts and what the tabs are, never before.
    readings: Mutex<Readings>,
    /// Which of its tabs are put into the person's language (translate.rs). Taken after the hosts, never before.
    translations: Mutex<translate::Translations>,
    /// Which sites agents may work on (agent_access.rs).
    agents: Mutex<agent_access::Allowed>,
    /// What they did here (activity.rs).
    activity: Mutex<Activity>,
    /// What sites gave the person to keep (downloads.rs). Taken after the hosts, never before.
    downloads: Mutex<downloads::Downloads>,
    /// What each site may use of this computer (permissions.rs), and what pages ask for now.
    permissions: Mutex<Permissions>,
    asks: Mutex<Asks>,
    /// Names and passwords sites ask for (logins.rs). Taken after the hosts, never before.
    logins: Mutex<logins::Logins>,
    /// What is being printed (printing.rs). Taken after the hosts, never before.
    printing: Mutex<printing::Printing>,
    /// What plays in its tabs (playing.rs). Taken after the hosts, never before.
    playing: Mutex<playing::Playing>,
    /// Films that go on in a small window (small.rs). Taken after the hosts, never before.
    small: Mutex<small::Small>,
    /// The tab that keeps the computer at work (busy.rs). Taken after the hosts, never before.
    busy: Mutex<busy::Busy>,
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
    /// The next tab's, window's or split's number.
    next: AtomicU32,
    /// A save of the history and the session is on its way.
    saving: AtomicBool,
    /// So is one of how far a page was read, which changes all the time and is written less often.
    saving_later: AtomicBool,
    /// Held from what is to be written being put together until it is: two at once would each write the file the other
    /// renames, or leave the older one there.
    writing: Mutex<()>,
    /// The browser's folder, for what is this computer's.
    folder: PathBuf,
    /// Where what the browser keeps is: the same one, or one in there (engine/vault.rs).
    kept: PathBuf,
    /// The profile's folder in that: cookies, storage and cache, as the system's engine keeps them.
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
        // Where it is the system's, there may be more than one: a backup that came back, and what was before. And none of them
        // while it does not say which.
        #[cfg(target_os = "linux")]
        let (folder, kept, state) = engine::vault::settle(app, folder);
        #[cfg(not(target_os = "linux"))]
        let kept = folder.clone();
        printing::begin(&folder);
        let base = app.state::<crate::state::AppState>().app_url();
        let profile = kept.join("profile");
        let mut session = Session::load(kept.join("session.json"), |sandbox| {
            editor::address_of(&base, sandbox)
        });
        let mut used = Vec::new();
        session.each_tab(|tab| used.extend(tab.account));
        let accounts = accounts::Accounts::load(kept.join("accounts.json"), &profile, used);
        Ok(Browser {
            hosts: Mutex::default(),
            history: Mutex::new(History::load(kept.join("history.json"), now())),
            icons: Mutex::new(icons::Icons::load(kept.join("icons.json"))),
            looks: Mutex::new(looks::Looks::load(kept.join("looks.json"))),
            blocker: Mutex::new(
                blocker::Blocker::load(kept.join("blocker.json"))
                    .with_lists(folder.join("blocker")),
            ),
            hidden: Mutex::new(hidden::Hidden::load(kept.join("hidden.json"))),
            folds: Mutex::new(fold::Folds::load(kept.join("folds.json"))),
            session: Mutex::new(session),
            accounts: Mutex::new(accounts),
            stands: Mutex::default(),
            readings: Mutex::new(Readings::load(kept.join("reading"))),
            translations: Mutex::new(translate::Translations::load(
                kept.join("translate.json"),
                folder.join("translate"),
            )),
            agents: Mutex::new(agent_access::Allowed::load(&folder.join("agents.json"))),
            activity: Mutex::new(Activity::load(folder.join("activity.json"))),
            downloads: Mutex::new(downloads::Downloads::load(folder.join("downloads.json"))),
            permissions: Mutex::new(Permissions::load(kept.join("permissions.json"))),
            asks: Mutex::default(),
            logins: Mutex::default(),
            printing: Mutex::default(),
            playing: Mutex::default(),
            small: Mutex::new(small::Small::load(kept.join("small.json"))),
            busy: Mutex::default(),
            extensions: Mutex::new(extensions::Extensions::load(kept.join("extensions"))),
            #[cfg(windows)]
            panel: Mutex::default(),
            passwords: passwords::Passwords::default(),
            fetching: Mutex::default(),
            #[cfg(target_os = "linux")]
            drag: Mutex::default(),
            #[cfg(target_os = "linux")]
            engine: engine::Engine::of(state),
            menu: Mutex::default(),
            heard: tokio::sync::watch::Sender::new(()),
            next: AtomicU32::new(1),
            saving: AtomicBool::new(false),
            saving_later: AtomicBool::new(false),
            writing: Mutex::default(),
            folder,
            kept,
            profile,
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

    fn playing(&self) -> MutexGuard<'_, playing::Playing> {
        self.playing.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn small(&self) -> MutexGuard<'_, small::Small> {
        self.small.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn busy(&self) -> MutexGuard<'_, busy::Busy> {
        self.busy.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn blocker(&self) -> MutexGuard<'_, blocker::Blocker> {
        self.blocker.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn hidden(&self) -> MutexGuard<'_, hidden::Hidden> {
        self.hidden.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn folds(&self) -> MutexGuard<'_, fold::Folds> {
        self.folds.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn session(&self) -> MutexGuard<'_, Session> {
        self.session.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn accounts(&self) -> MutexGuard<'_, accounts::Accounts> {
        self.accounts.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn stands(&self) -> MutexGuard<'_, Stands> {
        self.stands.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn readings(&self) -> MutexGuard<'_, Readings> {
        self.readings.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn translations(&self) -> MutexGuard<'_, translate::Translations> {
        self.translations
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    fn agents(&self) -> MutexGuard<'_, agent_access::Allowed> {
        self.agents.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn activity(&self) -> MutexGuard<'_, Activity> {
        self.activity.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn downloads(&self) -> MutexGuard<'_, downloads::Downloads> {
        self.downloads
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    fn permissions(&self) -> MutexGuard<'_, Permissions> {
        self.permissions
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    fn asks(&self) -> MutexGuard<'_, Asks> {
        self.asks.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn printing(&self) -> MutexGuard<'_, printing::Printing> {
        self.printing.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn logins(&self) -> MutexGuard<'_, logins::Logins> {
        self.logins.lock().unwrap_or_else(PoisonError::into_inner)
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
            .find(|(_, host)| host.has(id))
            .map(|(label, host)| work(label, host))
    }
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct State {
    tabs: Vec<Tab>,
    /// The tab in front; of a split, the one the bar is about.
    active: Option<u32>,
    /// The pages on screen: what the host has in the place of each stays to be seen until it is.
    laid: Vec<u32>,
    /// Whether the bar is away, folded into the tab in front (fold.rs); not said where it cannot be.
    #[serde(skip_serializing_if = "Option::is_none")]
    fold: Option<bool>,
    /// It is there as a press on that tab had it, whose arrow has it away again.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    fold_arrow: bool,
    /// What the page in front comes on, where it is to be shown in the dark (looks.rs).
    ground: Option<&'static str>,
    closed: Vec<Tab>,
    private: bool,
    /// The person's other accounts (accounts.rs), and whether a page can be opened with one here.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    accounts: Vec<accounts::Account>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    takes_accounts: bool,
    /// When a light site is shown in the dark.
    dark: looks::When,
    blocker: blocker::Shown,
    /// What is out of the pages of the site in front, taken out by hand.
    #[serde(skip_serializing_if = "Option::is_none")]
    hides: Option<hidden::Shown>,
    /// What the page in front is in, and whether it is put into the person's language, where that can be done.
    #[serde(skip_serializing_if = "Option::is_none")]
    translation: Option<translate::Shown>,
    /// Whether a film goes on in a small window as its tab is left, where it can.
    #[serde(skip_serializing_if = "Option::is_none")]
    small: Option<bool>,
    /// A tab of these that nobody looks at keeps the computer at work.
    #[serde(skip_serializing_if = "Option::is_none")]
    busy: Option<busy::Shown>,
    /// What the page in front asks to use, until it is answered.
    asking: Option<Asking>,
    /// The site it is from, or the way to it, wants a name and a password.
    login: Option<logins::Login>,
    /// The sheet over the page in front, which is to be printed (printing.rs), and whether a page can have one here.
    #[serde(skip_serializing_if = "Option::is_none")]
    printing: Option<printing::Shown>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    prints: bool,
    /// The site in front has a video that plays once the browser was started again (engine/protected.rs).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    restart_plays: bool,
    /// Whether H.264 plays, where that is Cisco's to do (engine/openh264.rs).
    #[cfg(target_os = "linux")]
    #[serde(skip_serializing_if = "Option::is_none")]
    h264: Option<engine::openh264::Shown>,
    /// The pages that see the screen, in this window or another (engine/sharing.rs).
    #[cfg(target_os = "linux")]
    #[serde(skip_serializing_if = "Vec::is_empty")]
    sharing: Vec<engine::sharing::Sharing>,
    /// This window is a monitor's of Intentic OS, whose bar its strip is.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    screen: bool,
    /// The other strips a tab can go to (moving.rs).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    windows: Vec<moving::Other>,
    /// A tab of one of those, dragged over this window: it comes to the end of this strip once it is let go.
    #[serde(skip_serializing_if = "Option::is_none")]
    arriving: Option<Tab>,
    /// How many tabs the private ones are, on Intentic OS's screen, where they have it to themselves (screen.rs).
    #[serde(skip_serializing_if = "Option::is_none")]
    private_tabs: Option<usize>,
    /// Where the person talks to their assistant there; not said while there is none to talk to.
    #[serde(skip_serializing_if = "Option::is_none")]
    room: Option<room::Shown>,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
enum Ask {
    /// Put the keyboard in the address bar, its text selected.
    Address,
    /// List what a new tab can be, over what is there; in private, where there is nothing to list, a tab at once.
    NewTab,
    History,
    /// Put the keyboard in the field over the page that looks for words in it (find.rs).
    Find,
    Downloads,
    /// Put the keyboard in the field the page in front has on the bar (bar.rs `wants_keys`).
    Field,
    /// Have the assistant over what is in front, or put it away (room.rs).
    Room,
    /// Put the keyboard on what stands under the assistant: the apps.
    Row,
    /// Escape was pressed there, which puts it away where it is over something.
    RoomAway,
}

fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| {
            u64::try_from(since.as_millis()).unwrap_or(u64::MAX)
        })
}

/* WHAT A HOST SHOWS. */

fn state_of(app: &AppHandle, label: &str) -> State {
    let browser = app.state::<Browser>();
    let dark = browser.looks().when();
    let hosts = browser.hosts();
    let mut state = hosts.get(label).map_or_else(State::default, |host| State {
        tabs: host.tabs.list().to_vec(),
        active: host.tab(),
        laid: host.stage.shown(),
        closed: host.tabs.closed(),
        private: host.private.is_some(),
        dark,
        screen: screen::is(label),
        windows: moving::strips(app, &hosts, label),
        arriving: moving::arriving(&hosts, label),
        private_tabs: screen::private_tabs(&hosts, label),
        room: host.room_shown(),
        ..State::default()
    });
    if let Some(host) = hosts.get(label) {
        state.busy = browser.busy().shown(host);
        for tab in &mut state.tabs {
            tab.returns = host.tabs.returns(tab.id).is_some();
        }
    }
    drop(hosts);
    let bar = fold::of(app, label);
    state.fold = bar.map(|stands| stands.away);
    state.fold_arrow = bar.is_some_and(|stands| !stands.away && stands.by_hand);
    state.small = small::shown(app, label);
    programs::equip(app, &mut state.tabs);
    let asking = state.active.and_then(|tab| browser.asks().of(tab).cloned());
    let login = state
        .active
        .and_then(|tab| browser.logins().of(tab).cloned());
    let printing = state.active.and_then(|tab| browser.printing().shown(tab));
    #[cfg(target_os = "linux")]
    let restart_plays = state
        .active
        .is_some_and(|tab| engine::protected::waits(&browser, tab));
    #[cfg(not(target_os = "linux"))]
    let restart_plays = false;
    let front = state.tabs.iter().find(|tab| Some(tab.id) == state.active);
    // As `Host::site`.
    let site = front.filter(|tab| tab.is_site());
    let blocker = browser.blocker().shown(
        site.map(|tab| tab.url.as_str()),
        state.private,
        blocker::tells(app, label),
    );
    let hides = site.and_then(|tab| browser.hidden().shown(tab, state.private));
    let ground = site.and_then(|tab| looks::ground(app, &tab.url, state.private));
    let accounts = match state.private {
        true => Vec::new(),
        false => browser.accounts().list().to_vec(),
    };
    let front = site
        .filter(|tab| by_site::site_of(&tab.url).is_some())
        .map(|tab| (tab.id, tab.url.as_str()));
    let translation = translate::of(app, label, front, state.private);
    State {
        accounts,
        takes_accounts: !state.private && accounts::offered(app, label),
        asking,
        login,
        printing,
        prints: printing::is_here(app),
        restart_plays,
        #[cfg(target_os = "linux")]
        h264: engine::openh264::of(&browser),
        #[cfg(target_os = "linux")]
        sharing: browser.engine.sharing(),
        blocker,
        hides,
        ground,
        translation,
        ..state
    }
}

fn tell(app: &AppHandle, label: &str) {
    entitle(app, label);
    let state = state_of(app, label);
    view::say(app, label, STATE_EVENT, state);
}

/// The same to the window tab `id` is in.
fn tell_of(app: &AppHandle, id: u32) {
    let label = app
        .state::<Browser>()
        .with_host_of(id, |label, _| label.to_string());
    if let Some(label) = label {
        tell(app, &label);
    }
}

/// The browser's own window is named after its page, as the taskbar and the window switcher show it. A monitor's has neither
/// over it, and keeps the one name it is known to the compositor by, whatever a page calls itself (shell/places.rs).
fn entitle(app: &AppHandle, label: &str) {
    if !label.starts_with(WINDOW) {
        return;
    }
    if let Some(title) = screen::title_of(label) {
        return view::entitle(app, label, &title);
    }
    let browser = app.state::<Browser>();
    let (title, sandbox, private) = {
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
        )
    };
    let title = sandbox
        .and_then(|sandbox| editor::name_of(app, &sandbox))
        .or(title)
        .map_or_else(window_title, |title| format!("{title} - {APP}"));
    let title = if private {
        format!("{title} (private)")
    } else {
        title
    };
    view::entitle(app, label, &title);
}

/// How wide window `label` is, by which what stands in its tabs is laid.
fn across(app: &AppHandle, label: &str) -> f64 {
    view::stood(app, label).map_or(0.0, |stood| f64::from(stood.size.0) / stood.scale.max(0.1))
}

/// Every page of `label`'s as it should stand: those in front built and drawn where the host leaves room, the others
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
        let folded = fold::of(&handle, &label).is_some_and(|stands| stands.away);
        let across = across(&handle, &label);
        let whose = room::whose(&handle, &label);
        // Where a page with another account keeps things, which is never where the others do.
        let session_of = |tab: &Tab, session: &pages::Session| match (tab.account, session) {
            (Some(account), pages::Session::Kept(own)) => {
                Some(pages::Session::Kept(accounts::folder(own, account)))
            }
            _ => None,
        };
        let (tabs, fronts, plan, place, cuts, session, in_front, room_gone, room_told) = {
            let mut hosts = browser.hosts();
            let session = if hosts.get(&label).is_some_and(|held| held.private.is_some()) {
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
            let Some(held) = hosts.get_mut(&label) else {
                return;
            };
            let has = |tab: &Tab| {
                if !drawn || tab.crashed || tab.trouble.is_some() || tab.reading.is_some() {
                    Front::Nothing
                } else if tab.program.is_some() {
                    Front::Program
                } else if tab.url.is_empty() {
                    Front::New
                } else {
                    Front::Page
                }
            };
            let panes = held.tabs.panes().into_iter();
            let fronts: Vec<(u32, Front, f64)> = panes
                .filter_map(|(id, share)| Some((id, has(held.tabs.get(id)?), share)))
                .collect();
            held.stage.folds(folded);
            let room_gone = room::settle(held, &whose, || browser.id());
            let plan = held.stage.next(&fronts);
            let hanging = held.stage.hanging();
            let in_front =
                programs::in_front(held, &plan.programs, &plan.pictured, hanging, across);
            (
                held.tabs.list().to_vec(),
                held.front(),
                plan,
                held.stage.place(),
                held.stage.cuts().to_vec(),
                session,
                in_front,
                room_gone,
                held.tell_room(),
            )
        };
        small::drawn(&handle, &label, if drawn { &fronts } else { &[] });
        // One that comes from another window with all it shows is this one's from here on.
        let ours = |page: Option<View>| page.filter(|page| pages::rehost(&host, page));
        let lay = |id: u32, page: View| match plan.laid.iter().find(|laid| laid.page == id) {
            Some(laid) => {
                let cuts: &[Cut] = if laid.over { &[] } else { &cuts };
                pages::draw(&host, &page, laid.place, cuts, laid.seen);
            }
            None if !plan.keep.contains(&id) => page.hide(),
            None => {}
        };
        let has_page = |tab: &&Tab| !tab.url.is_empty() && tab.program.is_none();
        for tab in tabs.iter().filter(has_page) {
            let is_front = fronts.contains(&tab.id);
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
                let own = session_of(tab, &session);
                let own = own.as_ref().unwrap_or(&session);
                let page = pages::build(&handle, &host, tab.id, url, own, place)
                    .map_err(|error| eprintln!("intentic: a page could not be opened: {error}"))
                    .ok()?;
                // What an agent's script may do on a site it may do as the person usually is there.
                if matches!(session, pages::Session::Kept(_)) && tab.account.is_none() {
                    scripts::page_up(&handle, &page, tab.id);
                }
                Some(page)
            });
            if let Some(page) = page {
                lay(tab.id, page);
            }
        }
        if let Some(id) = room_gone {
            room::gone(&handle, id);
        }
        let room = room::page(&handle, &host, place);
        let room_page = room.as_ref().map(|(id, _)| *id);
        if let Some((id, page)) = room {
            if let Some((_, line)) = room_told {
                page.eval(&line);
            }
            lay(id, page);
        }
        rest::begin(&handle);
        for id in &plan.close {
            if let Some(page) = view_of(&handle, *id) {
                #[cfg(windows)]
                if downloads::keeps(&page) {
                    continue;
                }
                page.close();
            }
        }
        #[cfg(target_os = "linux")]
        if let View::Engine(_) = &host {
            // All at once: it is that side that puts one over another.
            engine::window::laid(&handle, &label, &plan, &cuts);
        }
        if screen::is(&label) {
            crate::seams::screen().stands(&handle, &label, in_front);
        }
        for id in &plan.ask {
            bring_up(&handle, *id);
        }
        if plan.waits {
            give_up_on_host(&handle, &label);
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
        let drawn = tabs.iter().filter(|tab| tab.drawn.is_some());
        for id in drawn.map(|tab| tab.id).chain(room_page) {
            if let Some(page) = view::of(&handle, &editor::label(id)) {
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
    logins::moved(app, id, None);
    printing::page_gone(app, id);
    looks::page_gone(app, id);
    blocker::page_gone(app, id);
    app.state::<Browser>().hidden().page_gone(id);
    app.state::<Browser>().busy().page_gone(id);
    app.state::<Browser>().small().page_gone(id);
    app.state::<Browser>().translations().page_gone(id);
    playing::over(app, id, None);
    documents::gone(app, id);
    #[cfg(target_os = "linux")]
    {
        engine::protected::moved(app, id);
        engine::sharing::ended(app, id);
    }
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
                let is_new = |id: &u32| host.tabs.get(*id).is_some_and(|tab| tab.url.is_empty());
                host.front().iter().any(is_new) && host.stage.gives_up()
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
    let is_room = browser.with_host_of(id, |_, host| host.room_page() == Some(id));
    if is_room == Some(true) {
        // No tab says what it is called or how it loads; what it was goes with its process.
        if word == Word::Crashed {
            room::begins(app, id, true);
        }
        return;
    }
    let came = matches!(word, Word::Address(_));
    let mut held = false;
    // The visit this word tells of: of the page that is there in whole with it, or was there until it.
    let mut visit = None;
    let mut titled = None;
    let mut iconed = None;
    let mut stands = None;
    let mut waited = None;
    let mut moved_on = false;
    let mut found_all = false;
    let mut is_whole = false;
    let arrived = match word {
        Word::Loading(loading) => Some(loading),
        _ => None,
    };
    if let Some(loading) = arrived {
        crate::onboarding::page_loads(id, loading);
    }
    let told = browser.with_host_of(id, |label, host| {
        visit = host.visit(id, now(), false);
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
                        // One that only moves on in itself, as a feed does while it is looked through, has the same words.
                        if tab.loading {
                            tab.find = None;
                        }
                    }
                    tab.url = url;
                    if !same_site {
                        tab.favicon = None;
                        tab.bar.clear();
                        tab.refused = false;
                    }
                    if !tab.loading {
                        host.came.insert(id, now());
                    }
                }
            }
            Word::Title(title) => {
                let title = title.trim().to_string();
                tab.title = (!title.is_empty()).then_some(title);
                titled = tab.title.clone().map(|title| (tab.url.clone(), title));
            }
            Word::Icon(icon) => tab.favicon = (!icon.is_empty()).then_some(icon),
            Word::Going(url) => {
                (tab.loading, tab.moving) = (true, false);
                tab.going = Some(Going { url, since: now() });
                if let Some(find) = &mut tab.find {
                    find.stale = true;
                }
            }
            Word::Loading(loading) => {
                if loading {
                    host.came.insert(id, now());
                }
                // Still going when it ends, it came to no page: a download, or an address that was refused.
                is_whole = tab.loading && !loading && tab.going.is_none();
                tab.going = None;
                (tab.loading, tab.moving) = (loading, false);
                tab.crashed &= !loading;
                // A page anew says what it has there anew: until it does, a press would go to a page that is gone.
                if is_own && loading {
                    tab.bar.clear();
                }
            }
            Word::Crashed => {
                (tab.crashed, tab.loading, tab.going) = (true, false, None);
                tab.moving = false;
                tab.find = None;
                tab.bar.clear();
            }
            Word::Steps { back, forward } => {
                let beyond = browser.stands().beyond(id);
                (tab.back, tab.forward) = (back || beyond.0, forward || beyond.1);
            }
            Word::Stops { list, at } => {
                (tab.back, tab.forward) = browser.stands().listed(id, list, at);
            }
            Word::BareStore => tab.bare_store = true,
            Word::Unproven(is) => tab.unproven = is,
            Word::Dangerous(is) => tab.dangerous = is,
            Word::Zoom(size) => tab.zoom = (size != AS_MADE).then_some(size),
        }
        iconed = (tab.favicon != before.favicon)
            .then(|| Some((tab.url.clone(), tab.favicon.clone()?)))
            .flatten();
        let moved = *tab != before;
        found_all = before
            .find
            .is_some_and(|was| tab.find.as_ref().is_none_or(|now| now.stale && !was.stale));
        // The first page of a tab that waits to be seen, come from its site or read to its end.
        waited = match (host.stage.waits_for(id), arrived) {
            (true, Some(loading)) => Some(!loading),
            _ => None,
        };
        stands = (tab.url != before.url && !is_own).then(|| tab.url.clone());
        held = came && tab.pinned;
        // Nor is one known to do harm kept, to be offered again as they type.
        if private || is_own || tab.dangerous {
            (titled, iconed) = (None, None);
        }
        if is_whole {
            visit = host.visit(id, now(), true).or(visit.take());
        }
        moved.then(|| label.to_string())
    });
    remember(app, visit);
    if let Some((url, title)) = titled {
        browser.history().titled(&url, &title);
    }
    if let Some((url, icon)) = iconed {
        browser.icons().seen(&url, &icon);
    }
    if let Some(page) = stands {
        permissions::moved(app, id, Some(&page));
        logins::moved(app, id, Some(&page));
    }
    if held {
        pinned_site::hold(app, id);
    }
    if found_all {
        find::is_over(app, id);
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
    if arrived == Some(false) {
        find::loaded(app, id);
    }
    save_soon(app);
    if let Some(label) = told.flatten() {
        tell(app, &label);
    }
    browser.heard.send_replace(());
}

/// Puts `visits` in the history.
fn remember(app: &AppHandle, visits: impl IntoIterator<Item = Visit>) {
    let browser = app.state::<Browser>();
    for Visit {
        url,
        title,
        typed,
        at,
    } in visits
    {
        {
            let mut history = browser.history();
            history.visited(&url, typed, at);
            if let Some(title) = title {
                history.titled(&url, &title);
            }
        }
        blocker::visited(app, &url);
    }
}

/// Every page stayed on for as long as it takes is in the history by now, also one that has said nothing since it came.
fn settle(app: &AppHandle) {
    let visits: Vec<Visit> = app
        .state::<Browser>()
        .hosts()
        .values_mut()
        .flat_map(|host| {
            let ids: Vec<u32> = host.came.keys().copied().collect();
            ids.into_iter()
                .filter_map(|id| host.visit(id, now(), false))
                .collect::<Vec<_>>()
        })
        .collect();
    remember(app, visits);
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
        save(&app, false);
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

/// All of it, or at the app's `end` also what is written no more often than now and then. Whether it could.
fn save(app: &AppHandle, end: bool) -> bool {
    settle(app);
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
        for (label, host) in hosts.iter().filter(|(_, host)| host.private.is_none()) {
            match &host.key {
                Some(key) => session.keep(key, host.kept(&stands)),
                None => {
                    let monitor = screen::monitor_id(label);
                    let is_new = screen::stays(label)
                        && host
                            .tab()
                            .and_then(|id| host.tabs.get(id))
                            .is_some_and(Tab::is_new);
                    let kept = host.kept(&stands).map(|kept| kept.on(monitor, is_new));
                    windows.extend(kept.map(|kept| (label, kept)));
                }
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
    let (history, waits) = {
        let mut history = browser.history();
        (history.unsaved(now(), end), history.waits(now()))
    };
    if waits {
        save_later(app);
    }
    let activity = browser.activity().unsaved();
    let downloads = browser.downloads().unsaved();
    let icons = browser.icons().unsaved();
    let mut is_saved = true;
    let mut write = |what: &str, unsaved: Option<(PathBuf, Vec<u8>)>, again: &dyn Fn(&Path)| {
        let Some((file, bytes)) = unsaved else {
            return;
        };
        if let Err(error) = history::save(&file, &bytes) {
            eprintln!("intentic: the browser's {what} could not be saved: {error}");
            is_saved = false;
            again(&file);
        }
    };
    write("tabs", session, &|_| browser.session().not_saved());
    write("history", history, &|_| browser.history().not_saved());
    write("agents' activity", activity, &|_| {
        browser.activity().not_saved()
    });
    write("downloads", downloads, &|_| browser.downloads().not_saved());
    write("icons", icons, &|_| browser.icons().not_saved());
    let scripts = app.state::<scripts::Scripts>();
    for file in scripts.unsaved() {
        write("scripts", Some(file), &|file| scripts.not_saved(file));
    }
    is_saved
}

/// The app is ending: what was said since the last save, with every window as it stands.
pub fn before_exit(app: &AppHandle) {
    if app.try_state::<Browser>().is_some() {
        save(app, true);
        screen::ends();
        #[cfg(target_os = "linux")]
        engine::end(app);
    }
}

/// The app is about to end by a road no exit handler may hear (update.rs `install`): its windows as they stand, to come
/// back at once where it starts itself `again`. Said a second time, with no, where the ending did not come.
pub fn before_update(app: &AppHandle, again: bool) {
    app.state::<Browser>().session().restarting = again;
    save(app, true);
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
    let (label, private, account) = browser
        .with_host_of(id, |label, host| {
            let account = host.tabs.get(id).and_then(|tab| tab.account);
            (label.to_string(), host.private.is_some(), account)
        })
        .unwrap_or_default();
    let words = words.map(|words| match hidden::can(app, id) {
        true => words,
        false => words.hiding_nothing(),
    });
    if private || !accounts::offered(app, &label) {
        return (words, private);
    }
    let others = browser.accounts().beside(account);
    (words.map(|words| words.with(others)), private)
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
            menu::Does::Window { url, .. } => {
                open_new_window(&app, address::web(&url), accounts::of(&app, id));
            }
            menu::Does::As { url, account } => opened_as(&app, id, &url, false, account),
            menu::Does::Name(url) => accounts::name_one(&app, id, &url),
            menu::Does::Hide => hidden::pick(&app, id, hidden::Pick::Here),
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
    said_by(&page, "return String(getSelection());").await
}

/// What `script`, the body of a function, has `page` answer; nothing where it does not.
async fn said_by(page: &View, script: &str) -> String {
    let (say, heard) = tokio::sync::oneshot::channel();
    pages::run(page, script.into(), say);
    match tokio::time::timeout(std::time::Duration::from_secs(1), heard).await {
        Ok(Ok(Ok(text))) => text,
        _ => String::new(),
    }
}

/// A page asked for a new tab (`target=_blank`): beside it, and in front where that page was.
fn opened_by_page(app: &AppHandle, opener: u32, url: &str) {
    opened_from(app, opener, url, true);
}

/// Another tab from tab `opener`'s page, in front if `seen` and that page is; signed in as that one is.
fn opened_from(app: &AppHandle, opener: u32, url: &str, seen: bool) {
    let account = accounts::of(app, opener).unwrap_or(accounts::USUAL);
    opened_as(app, opener, url, seen, account);
}

/// The same, signed in with `account`.
fn opened_as(app: &AppHandle, opener: u32, url: &str, seen: bool, account: u32) {
    let Some(url) = address::web(url) else {
        return;
    };
    let browser = app.state::<Browser>();
    let Ok(account) = browser.accounts().chosen(account) else {
        return;
    };
    let tab = Tab {
        account,
        ..Tab::new(browser.id(), url.as_str())
    };
    let opened = browser.with_host_of(opener, |label, host| {
        let front = seen && host.tab() == Some(opener);
        let agent = host.tabs.get(opener).is_some_and(|opener| opener.agent);
        let tab = Tab {
            agent,
            opener: Some(opener),
            ..tab
        };
        host.tabs.open_from(opener, tab, front);
        if front {
            host.stage.turned();
        }
        (label.to_string(), front)
    });
    if let Some((label, front)) = opened {
        changed(app, &label);
        if front {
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
        // The one strip a monitor of Intentic OS has is that window.
        (Chord::NewWindow, _) if screen::is(label) => return ask(app, label, Ask::NewTab),
        (Chord::NewWindow, _) => return open_new_window(app, None, None),
        (Chord::PrivateWindow, _) => return open_window(app, None, true),
        (Chord::NewTab, _) => return ask(app, label, Ask::NewTab),
        (Chord::ReopenTab, _) => Act::Reopen { id: None },
        (Chord::Address, _) => return ask(app, label, Ask::Address),
        (Chord::History, _) => return ask(app, label, Ask::History),
        (Chord::Downloads, _) => return ask(app, label, Ask::Downloads),
        (Chord::Pin, Some(id)) => {
            let is_pinned = |host: &Host| host.tabs.get(id).is_some_and(|tab| tab.pinned);
            let pinned = !browser.hosts().get(label).is_some_and(is_pinned);
            Act::Pin { id, pinned }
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
                beside: None,
            },
            None => return,
        },
        (Chord::CloseTab, Some(id)) => Act::Close { id },
        (Chord::Read, Some(id)) => return reading::turn(app, id, None),
        (Chord::Find, Some(id)) => return find::open(app, id),
        (Chord::FindNext, Some(id)) => return find::step(app, id, Way::Next),
        (Chord::FindPrevious, Some(id)) => return find::step(app, id, Way::Back),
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
    act_on(app, label, act);
}

/// The host's own page is to show something it draws, and has the keyboard for it.
fn ask(app: &AppHandle, label: &str, what: Ask) {
    if let Some(host) = view::of(app, label) {
        host.set_focus();
    }
    view::say(app, label, ASK_EVENT, what);
}

/* WHAT A HOST ASKS. */

/// Side by side with tab `by`, at this side of it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub struct Beside {
    pub by: u32,
    pub side: Side,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "do", rename_all = "camelCase")]
pub enum Act {
    /// A tab at the strip's end, in front: on `url`, or a new one; or `beside` another. Signed in with `account`
    /// (accounts.rs), or as the tab in front is, with none said.
    Open {
        url: Option<String>,
        #[serde(default)]
        beside: Option<Beside>,
        #[serde(default)]
        account: Option<u32>,
    },
    /// Tab `id`'s page once more beside it, or the `url` of a link on it, signed in with `account`; a new tab is that
    /// account's from then on.
    As {
        id: u32,
        account: u32,
        #[serde(default)]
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
    /// The same, to be looked at: the system settings go, which would stand over it.
    LookAt {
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
    /// Look for `text` in it; or, with none said, be asked for some (find.rs).
    Find {
        id: u32,
        text: Option<String>,
    },
    FindStep {
        id: u32,
        back: bool,
    },
    FindEnd {
        id: u32,
    },
    /// Its page as large as it was made.
    ResetZoom {
        id: u32,
    },
    /// Its page is to be printed, as by the keys for it (printing.rs).
    Print {
        id: u32,
    },
    /// Whether films go on in a small window as their tab is left (small.rs).
    Small {
        on: bool,
    },
    /// Said of a tab that keeps the computer at work: it is to sleep, or to be let be (busy.rs).
    Busy {
        id: u32,
        rests: bool,
    },
    /// Something on its page is to go by hand, or to come back (hidden.rs).
    Hide {
        id: u32,
        how: hidden::Pick,
    },
    /// What the host found itself, of a document it draws.
    Found {
        id: u32,
        count: u32,
        at: u32,
    },
    /// The bar is to be away over what is in tab `id`, or to be there, from now on (fold.rs).
    Fold {
        id: u32,
        on: bool,
    },
    /// The keyboard came to what the host draws round tab `id`'s page, which stays without it.
    Pane {
        id: u32,
    },
    /// The tab on `path` of the editor's: a sandbox, a page of one, or a page of the person's own (editor.rs). `beside`
    /// another it is brought there, open already or not.
    Sandbox {
        path: String,
        #[serde(default)]
        beside: Option<Beside>,
    },
    /// What tab `id`'s page has on the bar was pressed, or something else was `said` with it (bar.rs).
    Bar {
        id: u32,
        item: String,
        #[serde(default)]
        said: Option<bar::Said>,
        #[serde(default)]
        under: Option<bar::Under>,
    },
    /// Tab `id` at this side of tab `by`, or of the one in front, side by side with it from now on.
    Beside {
        id: u32,
        by: Option<u32>,
        side: Side,
    },
    /// Out of the split it is in, a tab by itself again: at place `to` of the strip without it, or beside the others. In front,
    /// or `behind` what it stood beside.
    Part {
        id: u32,
        to: Option<usize>,
        #[serde(default)]
        behind: bool,
    },
    /// The split tab `id` is in is none any more; or only the `seam` between it and the tab at its left is undone.
    Separate {
        id: u32,
        #[serde(default)]
        seam: bool,
    },
    /// How much of a split's width each of its tabs has.
    Share {
        shares: Vec<(u32, f64)>,
    },
    /// To the strip of another window, or to whatever is under the pointer that let go of it; to a new one with neither
    /// (moving.rs).
    ToWindow {
        id: u32,
        window: Option<String>,
        at: Option<Pointer>,
    },
    /// It is held past its window's edge, `at` this place, for whichever strip is there to show; or no longer.
    Carry {
        id: u32,
        at: Option<Pointer>,
    },
    /// To the private tabs of Intentic OS's screen, or back from them (screen.rs).
    Private,
    /// On Intentic OS, to the desktop; or back from it to what it came over.
    Desktop,
    /// Something of where the person talks to their assistant there.
    Room {
        does: room::Does,
    },
}

/// Does `act`, asked for in window `label`: the window it was done in, where that is one with a strip or its own.
fn act_on(app: &AppHandle, label: &str, act: Act) -> Option<String> {
    // What it does may take a page away before it has said more.
    settle(app);
    let label = moving::done_in(app, label, &act)?;
    let label = label.as_str();
    match act {
        Act::ToWindow { id, window, at } if is_own(app, label, id) => {
            moving::to_window(app, label, id, window, at);
            return None;
        }
        Act::Carry { id, at } => {
            moving::carry(app, label, id, at.filter(|_| is_own(app, label, id)));
            return None;
        }
        Act::LookAt { id } => {
            crate::seams::screen().settings_done(app);
            return turn_tabs(app, label, Act::Select { id });
        }
        Act::Private => {
            screen::private(app, label);
            return None;
        }
        Act::Desktop => {
            if screen::is(label) {
                screen::desktop(app);
            }
            return None;
        }
        Act::Room { does } => {
            room::does(app, label, does);
            return None;
        }
        Act::Bar {
            id,
            item,
            said,
            under,
        } if is_own(app, label, id) => {
            bar::press(app, label, id, &item, said.as_ref(), under);
            return None;
        }
        Act::PinSandbox { sandbox, pinned } => {
            pinned::press(app, label, &sandbox, pinned);
            return None;
        }
        Act::Read { id, on } if is_own(app, label, id) => reading::turn(app, id, Some(on)),
        Act::ReadLink { id, url } if is_own(app, label, id) => reading::follow(app, id, &url),
        Act::ReadTo { id, url, at, title } if is_own(app, label, id) => {
            reading::stands(app, id, &url, at, title.as_deref());
        }
        Act::Find { id, text } if is_own(app, label, id) => match text {
            Some(text) => find::begin(app, id, text),
            None => find::open(app, id),
        },
        Act::FindStep { id, back } if is_own(app, label, id) => {
            find::step(app, id, if back { Way::Back } else { Way::Next });
        }
        Act::FindEnd { id } if is_own(app, label, id) => find::end(app, id),
        Act::ResetZoom { id } if is_own(app, label, id) => {
            if let Some(page) = view_of(app, id) {
                pages::reset_zoom(&page);
            }
        }
        Act::Print { id } if is_own(app, label, id) => printing::press(app, id),
        Act::Small { on } => small::turn(app, on),
        Act::Busy { id, rests } if is_own(app, label, id) => busy::answered(app, id, rests),
        Act::Hide { id, how } if is_own(app, label, id) => {
            hidden::pick(app, id, how);
            // Escape is the page's to hear, and what was pressed is the browser's.
            focus_page(app, label);
        }
        Act::Found { id, count, at } if is_own(app, label, id) => {
            find::found(app, id, count, at, true);
        }
        Act::Fold { id, on } if is_own(app, label, id) => fold::turn(app, id, on),
        Act::Pane { id } if is_own(app, label, id) => keys_in_pane(app, id),
        Act::Back { id } => match returns(app, label, id) {
            // First the one it goes to: its neighbour on the strip would be in front for a moment.
            Some(opener) => {
                turn_tabs(app, label, Act::Select { id: opener });
                return turn_tabs(app, label, Act::Close { id });
            }
            None => return turn_tabs(app, label, Act::Back { id }),
        },
        act => return turn_tabs(app, label, act),
    }
    None
}

/// The tab of window `label` Back goes to from tab `id`, which goes with that.
fn returns(app: &AppHandle, label: &str, id: u32) -> Option<u32> {
    let browser = app.state::<Browser>();
    let hosts = browser.hosts();
    hosts.get(label)?.tabs.returns(id)
}

/// Whether tab `id`'s page is in window `label`: a host acts on its own tabs alone.
fn is_own(app: &AppHandle, label: &str, id: u32) -> bool {
    let browser = app.state::<Browser>();
    let hosts = browser.hosts();
    hosts.get(label).is_some_and(|host| host.has(id))
}

/// What is done to the tabs themselves.
fn turn_tabs(app: &AppHandle, label: &str, act: Act) -> Option<String> {
    // The keyboard goes to the page these bring to the front, as in every browser; a new tab's is the address bar's.
    let to_front = match &act {
        Act::Open { url, .. } => url.is_some(),
        Act::As { .. }
        | Act::Navigate { .. }
        | Act::Select { .. }
        | Act::Beside { .. }
        | Act::Part { .. }
        | Act::Separate { .. }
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
        Act::Open { url: Some(url), .. } | Act::Navigate { url, .. } => {
            address::web(url).and_then(|url| editor::path_in(app, label, &url))
        }
        _ => None,
    };
    if let Some(path) = path {
        let beside = match act {
            Act::Open { beside, .. } => beside,
            _ => None,
        };
        return Act::Sandbox { path, beside };
    }
    let browser = app.state::<Browser>();
    let hosts = browser.hosts();
    let is_drawn = |id: u32| {
        let tab = hosts.get(label).and_then(|host| host.tabs.get(id));
        tab.is_some_and(|tab| !tab.is_site())
    };
    match act {
        Act::Navigate { id, url } if is_drawn(id) => Act::OpenFrom { id, url },
        act => act,
    }
}

fn do_act(app: &AppHandle, label: &str, act: Act) {
    let act = match intentics(app, label, act) {
        Act::Sandbox { path, beside } => return editor::open(app, label, &path, beside),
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
    let mut window_back = None;
    // What stood in the tab that was closed.
    let mut ended = None;
    // A sandbox whose tab it was that was pinned, or let go: the person's choice wherever they sign in.
    let mut kept = None;
    let mut pinned = None;
    let mut unsaid = false;
    {
        let mut hosts = browser.hosts();
        let host = hosts.entry(label.to_string()).or_default();
        let front = host.tab();
        // A host acts on its own tabs alone.
        let own = |host: &Host, id: u32| host.has(id);
        match act {
            Act::Open {
                url,
                beside,
                account,
            } => {
                let account = account.or(host.account()).unwrap_or(accounts::USUAL);
                let Ok(account) = browser.accounts().chosen(account) else {
                    return;
                };
                let url = url.as_deref().and_then(address::asked);
                let id = browser.id();
                let url = url.as_ref().map_or("", |url| url.as_str());
                host.tabs.open(Tab {
                    account: account.filter(|_| host.private.is_none()),
                    ..Tab::new(id, url)
                });
                if let Some(Beside { by, side }) = beside {
                    host.tabs.join(id, by, side, browser.id());
                }
            }
            Act::As { id, account, url } => {
                let account = browser.accounts().chosen(account);
                let tab = host.tabs.get_mut(id).filter(|_| host.private.is_none());
                let (Ok(account), Some(tab)) = (account, tab) else {
                    return;
                };
                match address::asked(url.as_deref().unwrap_or(&tab.url)) {
                    None => tab.account = account,
                    Some(url) => {
                        let next = Tab {
                            account,
                            ..Tab::new(browser.id(), url.as_str())
                        };
                        host.tabs.open_from(id, next, true);
                    }
                }
            }
            Act::Beside { id, by, side } => {
                let Some(by) = by.or(front) else {
                    return;
                };
                if !host.tabs.join(id, by, side, browser.id()) {
                    return;
                }
            }
            Act::Part { id, behind, .. } if behind => {
                if !host.tabs.part_behind(id) {
                    return;
                }
            }
            Act::Part { id, to, .. } => {
                if !host.tabs.part(id, to) {
                    return;
                }
                host.tabs.select(id);
            }
            Act::Separate { id, seam } => {
                let is_done = if seam {
                    host.tabs.cut(id, browser.id())
                } else {
                    host.tabs.separate(id)
                };
                if !is_done {
                    return;
                }
            }
            Act::Share { shares } => host.tabs.share(&shares),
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
                        tab.find = None;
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
            Act::Pin {
                id,
                pinned: is_pinned,
            } => {
                host.tabs.pin(id, is_pinned);
                pinned = Some(id);
                let private = host.private.is_some();
                if let Some(tab) = host.tabs.get(id) {
                    unsaid = browser.folds().unsays(tab, private, Instant::now());
                }
                let tab = host.tabs.get(id).filter(|_| host.private.is_none());
                if let Some(tab) = tab {
                    browser.folds().sees(tab);
                }
                kept = tab
                    .filter(|tab| tab.drawn == Some(Drawn::Editor))
                    .and_then(|tab| Some((tab.sandbox.clone()?, is_pinned)));
            }
            // A program's window is asked to go, and its tab goes with it: it may have something to ask first.
            Act::Close { id }
                if host.tabs.get(id).is_some_and(|tab| {
                    let is_programs = |program| program != Program::Own;
                    tab.window.is_some() && tab.program.is_some_and(is_programs)
                }) =>
            {
                let window = host.tabs.get(id).and_then(|tab| tab.window);
                drop(hosts);
                if let Some(window) = window {
                    crate::seams::screen().ends(app, window, false);
                }
                return;
            }
            Act::Close { id } => {
                if let Some(gone) = host.tabs.close(id) {
                    ended = gone.window;
                    host.typed.remove(&id);
                    host.came.remove(&id);
                    closed = Some(id);
                    host.stage.closed(id);
                    emptied = host.tab().is_none();
                    // There is always something on the screen.
                    if emptied && screen::stays(label) {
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
                    next
                } else {
                    id
                };
                host.typed.insert(id);
                host.came.remove(&id);
                let mut looked = false;
                if let Some(tab) = host.tabs.get_mut(id) {
                    if tab.reading.take().is_some() && tab.asleep {
                        // The page its document was of is gone, and one is made on this.
                        (tab.back, tab.forward) = browser.stands().went(id, url.as_str());
                        tab.asleep = false;
                    }
                    tab.loading = true;
                    tab.crashed = false;
                    looked = tab.find.take().is_some();
                    // A new tab's first page is built on its address by `draw`; any other goes there itself.
                    tab.url = url.to_string();
                }
                let private = host.private.is_some();
                to(
                    id,
                    Box::new(move |page| {
                        if looked {
                            pages::find_end(page);
                        }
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
            | Act::ToWindow { .. }
            | Act::Carry { .. }
            | Act::LookAt { .. }
            | Act::Private
            | Act::Desktop
            | Act::Room { .. }
            | Act::PinSandbox { .. }
            | Act::Read { .. }
            | Act::ReadLink { .. }
            | Act::ReadTo { .. }
            | Act::Find { .. }
            | Act::FindStep { .. }
            | Act::FindEnd { .. }
            | Act::ResetZoom { .. }
            | Act::Print { .. }
            | Act::Hide { .. }
            | Act::Busy { .. }
            | Act::Small { .. }
            | Act::Found { .. }
            | Act::Fold { .. }
            | Act::Pane { .. }
            | Act::Sandbox { .. } => return,
        }
        if host.tab() != front {
            host.stage.turned();
        }
    }
    if let Some(id) = closed {
        forget(app, id);
    }
    if let Some(id) = pinned {
        pinned_site::hold(app, id);
    }
    if unsaid {
        fold::tell_all(app);
    }
    if let Some(window) = ended {
        crate::seams::screen().ends(app, window, true);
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

/// The keyboard came to page `id`: in a split, that is the one the bar is about from now on.
fn keys_in_pane(app: &AppHandle, id: u32) {
    let browser = app.state::<Browser>();
    let turned = browser.with_host_of(id, |label, host| {
        let is_other = host.tab() != Some(id) && host.shows(id);
        (is_other && host.tabs.select(id)).then(|| label.to_string())
    });
    if let Some(label) = turned.flatten() {
        tell(app, &label);
        save_soon(app);
    }
}

/// Whether there was a page in front to give it to, or a window that stands there. On the main thread.
fn focus_drawn(app: &AppHandle, label: &str) -> bool {
    if room::keys(app, label) {
        return true;
    }
    let window = {
        let browser = app.state::<Browser>();
        let hosts = browser.hosts();
        let front = hosts.get(label).and_then(|host| host.tabs.get(host.tab()?));
        front.and_then(|tab| tab.window)
    };
    if let Some(window) = window {
        crate::seams::screen().keyboard_to(app, window);
        return true;
    }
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
        moving::heard(&handle, &label, event);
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
        _ if gone.private.is_some() => {}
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
    let gone = gone?;
    browser.small().window_gone(label);
    forget_pages(app, &gone);
    Some(gone)
}

/// Nothing is held of the pages of `gone` any longer, whose window went.
fn forget_pages(app: &AppHandle, gone: &Host) {
    let browser = app.state::<Browser>();
    for id in gone
        .tabs
        .list()
        .iter()
        .map(|tab| tab.id)
        .chain(gone.room_page())
    {
        forget(app, id);
    }
    if gone.private.is_some() && !browser.hosts().values().any(|host| host.private.is_some()) {
        browser.looks().private_gone();
        browser.blocker().private_gone();
        browser.hidden().private_gone();
        browser.folds().private_gone();
        browser.translations().private_gone();
        #[cfg(target_os = "linux")]
        browser.engine.dangers.private_gone();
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
    downloads::broke(app);
    for (_, gone) in &gone {
        forget_pages(app, gone);
    }
    for (label, gone) in gone {
        // By itself: what is restored from it asks for the same.
        let kept = gone.kept(&browser.stands());
        match kept {
            _ if gone.private.is_some() => screen::failed(&label),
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
        WindowEvent::CloseRequested { .. } => downloads::window_closes(app, label),
        WindowEvent::Destroyed => downloads::window_gone(app, label),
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
fn tabs_of(browser: &Browser, kept: Kept) -> Tabs {
    let mut kept = kept
        .without(|tab| !accounts::stays(browser, tab))
        .unwrap_or_default()
        .at_home();
    let stood: Vec<stands::Kept> = kept
        .tabs
        .iter_mut()
        .map(|tab| std::mem::take(&mut tab.stands))
        .collect();
    let mut tabs = Tabs::restored(kept, || browser.id());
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
        tabs: kept.map_or_else(Tabs::default, |kept| tabs_of(browser, kept)),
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
    hold(app, &webview);
    Ok(state_of(app, webview.label()))
}

#[tauri::command]
pub async fn browser_act(webview: View, act: Act) -> Result<(), String> {
    refused(&webview)?;
    act_on(webview.app_handle(), webview.label(), act);
    Ok(())
}

/// Where what is in front goes in the host's window, and which parts of it something of the host's lies over; no place while
/// the host draws over all of it. `tabs` are the ones it had in front as it said so, and of those it draws its `own` itself;
/// `rows` are what it draws over the page of some, and how high (find.rs); and in `room` it has the person's assistant
/// (room.rs).
// They are the fields of what the page says, each by its name there.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn browser_place(
    webview: View,
    place: Option<Place>,
    cuts: Vec<Cut>,
    tabs: Vec<u32>,
    own: Vec<u32>,
    rows: Vec<(u32, f64)>,
    hanging: Vec<Cut>,
    room: Option<RoomPlace>,
) -> Result<(), String> {
    refused(&webview)?;
    let app = webview.app_handle();
    let place = place.filter(|place| place.width >= 1.0 && place.height >= 1.0);
    let moved = app
        .state::<Browser>()
        .hosts()
        .get_mut(webview.label())
        .is_some_and(|host| {
            let front = host.front();
            let hangs = host.stage.hangs(hanging);
            let is_elsewhere = host.stage.room_at(room.filter(RoomPlace::is_any));
            host.stage.said(place, cuts, &tabs, &own, &rows, &front) || hangs || is_elsewhere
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

/// Tab `id`'s page, or the window that stands in it, as it looks now (pages.rs `picture`), as image bytes; empty where there
/// is none.
#[tauri::command]
pub async fn browser_picture(webview: View, id: u32) -> Result<tauri::ipc::Response, String> {
    refused(&webview)?;
    let app = webview.app_handle();
    let window = {
        let browser = app.state::<Browser>();
        let hosts = browser.hosts();
        let host = hosts.get(webview.label());
        host.and_then(|host| host.tabs.get(id))
            .map(|tab| tab.window)
    };
    let picture = match (window, view_of(app, id)) {
        (Some(Some(window)), _) => {
            let app = app.clone();
            let taken = move || crate::seams::screen().picture_of(&app, window);
            tauri::async_runtime::spawn_blocking(taken)
                .await
                .unwrap_or_default()
        }
        (Some(None), Some(page)) => pages::picture(&page).await,
        _ => None,
    };
    Ok(tauri::ipc::Response::new(picture.unwrap_or_default()))
}

/// The dialogs this page is to draw while it has a picture of the windows in the tabs `own`, over which this hangs, as they
/// look now: one picture as large as the host, seen through everywhere else, as image bytes; empty where there are none.
#[tauri::command]
pub async fn browser_dialogs(
    webview: View,
    own: Vec<u32>,
    hanging: Vec<Cut>,
) -> Result<tauri::ipc::Response, String> {
    refused(&webview)?;
    let (app, label) = (webview.app_handle().clone(), webview.label().to_string());
    let across = across(&app, &label);
    let front = {
        let browser = app.state::<Browser>();
        let hosts = browser.hosts();
        let host = hosts.get(&label);
        host.map(|host| programs::under(host, &own, &hanging, across))
    };
    let taken = move || crate::seams::screen().picture_over(&app, &label, front?);
    let picture = tauri::async_runtime::spawn_blocking(taken).await;
    let picture = picture.unwrap_or_default().unwrap_or_default();
    Ok(tauri::ipc::Response::new(picture))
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
    let there = moving::elsewhere(&browser.hosts(), webview.label());
    Ok(there.into_iter().map(|(_, tab)| tab).collect())
}

#[tauri::command]
pub async fn browser_history(
    webview: View,
    since: Option<String>,
) -> Result<tauri::ipc::Response, String> {
    refused(&webview)?;
    let app = webview.app_handle();
    settle(app);
    let browser = app.state::<Browser>();
    let history = browser.history();
    // Written out here, of what it holds: all of it is asked for as a window opens, and is not copied first.
    serde_json::to_string(&history.answer(since.as_deref(), now()))
        .map(tauri::ipc::Response::new)
        .map_err(|error| error.to_string())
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
    if all {
        downloads::forget_all(app);
    }
    let is_gone = |url: &str| all || gone.contains(url);
    {
        let mut hosts = browser.hosts();
        let mut stands = browser.stands();
        stands.forget(is_gone);
        for host in hosts.values_mut() {
            host.tabs.forget_closed(is_gone);
            host.tabs.each(|tab| {
                if let Some(ways) = stands.ways(tab.id) {
                    (tab.back, tab.forward) = ways;
                }
            });
        }
    }
    let mut session = browser.session();
    session.each_tab(|tab| tab.stands.forget(&is_gone));
    if all {
        session.forget_closed();
    }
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
    if screen::is(webview.label()) {
        // There is a strip for each monitor, and one for what is private.
        screen::open_in(app, webview.label(), url, private);
    } else if private {
        // Alone: the windows the last run left are not what somebody opening a private one asked to see.
        open_window(app, url, true);
    } else {
        open_new_window(app, url, None);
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

/// Keeps adverts and trackers out, on every site nothing was said of; tells the ones that ask about cookies no, where
/// `notices`; and is `strict` with what a site learns, or not.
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
    let (tab, page) = site_in_front(app, webview.label()).unwrap_or_default();
    Ok(permissions::of(app, tab, &page))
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
    let (tab, page) = site_in_front(app, webview.label()).ok_or("There is no page in front.")?;
    permissions::set(app, webview.label(), (tab, &page), permission, setting)
}

/// The person's answer to what a page asked (`State::asking`).
#[tauri::command]
pub async fn browser_answer(webview: View, id: u32, reply: Reply) -> Result<(), String> {
    refused(&webview)?;
    permissions::reply(webview.app_handle(), webview.label(), id, reply)
}

/// The name and the password a site asked for (`State::login`); neither, and it says itself what it does without.
#[tauri::command]
pub async fn browser_log_in(
    webview: View,
    id: u32,
    given: Option<logins::Given>,
) -> Result<(), String> {
    refused(&webview)?;
    logins::answered(webview.app_handle(), webview.label(), id, given.as_ref());
    Ok(())
}

/// The person's answer to `State::restart_plays`: the browser starts again, `now` or when they next do it.
#[tauri::command]
pub async fn browser_restart(webview: View, now: bool) -> Result<(), String> {
    refused(&webview)?;
    #[cfg(target_os = "linux")]
    return engine::protected::answered(&webview, now);
    #[cfg(not(target_os = "linux"))]
    {
        let _ = now;
        Ok(())
    }
}

/// Plays H.264 with Cisco's decoder (`State::h264`), or not.
#[tauri::command]
pub async fn browser_h264(webview: View, on: bool) -> Result<(), String> {
    refused(&webview)?;
    #[cfg(target_os = "linux")]
    return engine::openh264::choose(webview.app_handle(), on);
    #[cfg(not(target_os = "linux"))]
    {
        let _ = on;
        Ok(())
    }
}

/// What Cisco wants said with its decoder, its licence among it.
#[tauri::command]
pub async fn browser_h264_licence(webview: View) -> Result<String, String> {
    refused(&webview)?;
    #[cfg(target_os = "linux")]
    return engine::openh264::words(&webview.app_handle().state::<Browser>());
    #[cfg(not(target_os = "linux"))]
    Ok(String::new())
}

/// Tab `id`'s page sees the screen no more (`State::sharing`).
#[tauri::command]
pub async fn browser_stop_sharing(webview: View, id: u32) -> Result<(), String> {
    refused(&webview)?;
    #[cfg(target_os = "linux")]
    engine::sharing::stop(&webview, id);
    #[cfg(not(target_os = "linux"))]
    let _ = id;
    Ok(())
}

/// Everything the site in front keeps here, its sign-in with it, and what it was allowed; then its page again. Of the
/// account it is signed in with there, and of no other.
#[tauri::command]
pub async fn browser_clear_site(webview: View) -> Result<(), String> {
    refused(&webview)?;
    let app = webview.app_handle();
    let gone = || "There is no page in front.".to_string();
    let page = page_in_front(&webview)
        .filter(|page| crate::labels::is_site(page.label()))
        .ok_or_else(gone)?;
    let (tab, site) = site_in_front(app, webview.label())
        .and_then(|(tab, page)| Some((tab, address::origin(&page)?)))
        .ok_or_else(gone)?;
    permissions::clear(app, tab, &site)?;
    {
        let browser = app.state::<Browser>();
        let account = accounts::of(app, tab);
        let its: HashSet<u32> = {
            let hosts = browser.hosts();
            let tabs = hosts.values().flat_map(|host| host.tabs.with(account));
            tabs.collect()
        };
        let is_of_site = |page: &str| address::origin(page).as_deref() == Some(site.as_str());
        browser
            .stands()
            .cleared(|tab, page| its.contains(&tab) && is_of_site(page));
        browser.session().each_tab(|tab| {
            if tab.account == account {
                tab.stands.cleared(&tab.url, &is_of_site);
            }
        });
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

/// The tab in front that has a site in it, and its address.
fn site_in_front(app: &AppHandle, label: &str) -> Option<(u32, String)> {
    let browser = app.state::<Browser>();
    let hosts = browser.hosts();
    let site = hosts.get(label)?.site();
    site.map(|tab| (tab.id, tab.url.clone()))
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
            beside: None,
            account: Some(accounts::USUAL),
        },
    );
    moving::raise(app, &label);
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

/// A window asked for in the app, its page signed in with `account`: the first of a run comes with the windows the last
/// one left.
fn open_new_window(app: &AppHandle, url: Option<tauri::Url>, account: Option<u32>) {
    bring_back(app);
    let mut host = Host::on_new_tab(&app.state::<Browser>(), url.as_ref());
    host.tabs.each(|tab| tab.account = account);
    open_host(app, host);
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
    // Intentic OS's screen has a strip for each monitor, and no window beside them.
    if crate::machine::kiosk() {
        return screen::takes_in(app, host);
    }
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
        for tab in gone.tabs.list() {
            forget(app, tab.id);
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
    app.state::<Browser>().hosts().insert(label.clone(), host);
    put_up(app, label, then);
}

/// What a window of the browser's is called with no page in front. Pure.
fn window_title() -> String {
    format!("{NAME} - {APP}")
}

/// What the window of host `label` is called from the first, which is where Intentic OS's compositor puts it by.
fn opening_title(label: &str) -> String {
    screen::title_of(label).unwrap_or_else(window_title)
}

/// The window of host `label`, on screen.
fn put_up(app: &AppHandle, label: String, then: impl FnOnce(&str) + Send + 'static) {
    build_host(app, label, None, move |app, label| {
        if screen::is(label) {
            screen::comes_up(app, label);
        } else {
            view::reveal(app, label);
        }
        then(label);
    });
}

/// The window of host `label`, at `frame` where one is said; `then` once it is there, not on screen yet, off the main
/// thread. A host whose window cannot be made is none.
fn build_host(
    app: &AppHandle,
    label: String,
    frame: Option<crate::windows::bounds::Frame>,
    then: impl FnOnce(&AppHandle, &str) + Send + 'static,
) {
    // Off the caller's thread: a window built inside a webview's own event waits on itself on Windows.
    let app = app.clone();
    std::thread::spawn(move || {
        #[cfg(target_os = "linux")]
        if engine::is_up(&app) {
            engine::window::open(&app, &label, frame);
            return then(&app, &label);
        }
        let title = opening_title(&label);
        match crate::windows::local_pages::build_browser_window(&app, &label, &title, frame) {
            Ok(window) => {
                follow(&app, window.as_ref());
                then(&app, &label);
            }
            Err(error) => {
                eprintln!("intentic: {error}");
                app.state::<Browser>().hosts().remove(&label);
                screen::failed(&label);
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

/// A launch that asks for the browser ([`ARG`]): whether it was one.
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
    fn a_page_says_beside_what_a_thing_is_to_open_and_at_which_side() {
        let said = |act: serde_json::Value| serde_json::from_value::<Act>(act).unwrap();
        let beside = Some(Beside {
            by: 3,
            side: Side::Left,
        });
        let at = serde_json::json!({ "by": 3, "side": "left" });
        assert_eq!(
            said(serde_json::json!({ "do": "open", "url": "https://a.test/", "beside": at })),
            Act::Open {
                url: Some("https://a.test/".into()),
                beside,
                account: None
            }
        );
        let path = "/?sandbox=a".to_string();
        assert_eq!(
            said(serde_json::json!({ "do": "sandbox", "path": path, "beside": at })),
            Act::Sandbox {
                path: path.clone(),
                beside
            }
        );
        assert_eq!(
            said(serde_json::json!({ "do": "sandbox", "path": path })),
            Act::Sandbox { path, beside: None }
        );
        assert_eq!(serde_json::json!(Ask::NewTab), "newTab");
    }

    #[test]
    fn a_page_says_where_a_tab_goes_as_it_leaves_a_split_or_leaves_that_out() {
        let said = |act: serde_json::Value| serde_json::from_value::<Act>(act).unwrap();
        let part = |to: Option<usize>, behind: bool| Act::Part { id: 4, to, behind };
        assert_eq!(
            [
                said(serde_json::json!({ "do": "part", "id": 4 })),
                said(serde_json::json!({ "do": "part", "id": 4, "to": 2 })),
                said(serde_json::json!({ "do": "part", "id": 4, "behind": true })),
                said(serde_json::json!({ "do": "separate", "id": 4 })),
                said(serde_json::json!({ "do": "separate", "id": 4, "seam": true })),
            ],
            [
                part(None, false),
                part(Some(2), false),
                part(None, true),
                Act::Separate { id: 4, seam: false },
                Act::Separate { id: 4, seam: true },
            ]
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

    /// A window whose one tab came to `url` at 5000, there in whole or not yet.
    fn came_to(url: &str) -> Host {
        let mut host = Host::default();
        host.tabs.open(Tab::new(7, url));
        host.came.insert(7, 5000);
        host
    }

    #[test]
    fn a_page_is_visited_once_it_is_there_or_was_stayed_on() {
        let page = "https://a.test/";
        let visit = Visit {
            url: page.into(),
            title: None,
            typed: false,
            at: 5000,
        };
        assert_eq!(came_to(page).visit(7, 5001, true), Some(visit.clone()));

        let mut host = came_to(page);
        assert_eq!(host.visit(7, 5000 + VISIT_MS - 1, false), None);
        assert_eq!(host.visit(7, 5000 + VISIT_MS, false), Some(visit));
        // Once for each time it came.
        assert_eq!(host.visit(7, 9000, true), None);
    }

    #[test]
    fn a_visit_was_typed_only_where_its_address_was() {
        let mut host = came_to("https://a.test/");
        host.typed.insert(7);
        assert!(host.visit(7, 9000, true).is_some_and(|visit| visit.typed));
        host.came.insert(7, 9000);
        assert!(host.visit(7, 9900, true).is_some_and(|visit| !visit.typed));
    }

    #[test]
    fn nothing_is_visited_in_a_private_window_or_off_the_web() {
        let mut private = came_to("https://a.test/");
        private.private = Some(Permissions::default());
        assert_eq!(private.visit(7, 9000, true), None);

        let mut harmful = came_to("https://a.test/");
        harmful.tabs.get_mut(7).unwrap().dangerous = true;
        assert_eq!(harmful.visit(7, 9000, true), None);

        assert_eq!(came_to("").visit(7, 9000, true), None);
        assert_eq!(came_to("about:blank").visit(7, 9000, true), None);
    }

    #[test]
    fn an_icon_stays_while_the_site_does() {
        assert_eq!(site("https://a.test/x"), site("https://a.test/y?z"));
        assert_ne!(site("https://a.test/"), site("http://a.test/"));
        assert_ne!(site("https://a.test/"), site("https://b.test/"));
    }
}
