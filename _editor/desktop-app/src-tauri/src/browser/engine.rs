//! INTENTIC BROWSER ON AN ENGINE OF ITS OWN (2026-12-25): its windows are drawn by Chromium as this company builds it
//! (`_editor/browser-engine`), in a program of their own, since no window of the app's toolkit can hold a page of that
//! engine's on Wayland. This side decides everything it did before (tabs, history, permissions, what is blocked); that side
//! puts on screen what it is told and says what happens there, over one socket (the `browser-engine/wire` crate).
//!
//! Linux alone, and only where the engine is there and starts: without it the browser is drawn by the system's engine as
//! before (pages.rs), and so is the browser that is a tile of This computer's.
//!
//! - supply.rs: where the engine comes from.
//! - process.rs: the program, its start and its end.
//! - container.rs, door.rs: what of this computer it sees on Intentic OS, where it is kept apart from the person's account.
//! - openh264.rs: Cisco's decoder of H.264, which each computer fetches from Cisco.
//! - moved.rs: the sign-ins a person had in the system's engine.
//! - window.rs: a window of the browser's own, and the app's page that fills it.
//! - page.rs: a tab's page, or a sandbox's.
//! - picks.rs, fetches.rs: the files a page is given and what it hands over, where the engine sees none of the person's.
//! - prints.rs: a page printed there, as a PDF for the sheet over it (printing.rs).
//! - playing.rs: what plays in a page, and its site's answer to the keys for that.
//! - protocol.rs: the engine's DevTools protocol, by which a page is asked for most things.
//! - calls.rs: the app's commands, as that page calls them.
//! - usage.rs: what each page uses, for the system's telemetry on Intentic OS.

pub mod by_device;
pub(crate) mod calls;
pub mod container;
pub mod dangers;
mod door;
mod fetches;
mod moved;
mod notified;
pub mod openh264;
mod page;
mod picks;
mod playing;
mod prints;
mod process;
pub mod protected;
mod protocol;
pub mod sharing;
mod sheets;
mod shown;
mod supply;
mod tells;
mod usage;
pub mod vault;
pub mod window;

pub use page::{stop_fetch, Kind, FILES};
pub use playing::act as act_on_playing;
pub use prints::{lay_out, print, print_ends};
pub use process::beside;
pub use supply::renew;

use super::drops::{self, Onto};
use super::find::Way;
use super::pages::Step;
use super::{editor, logins, pages, scripts, Browser};
use intentic_browser_wire::{About, Order, Profile, Reply, Word};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;
use tauri::{AppHandle, Manager};

/// What the engine's windows are known by on Intentic OS (shell/places.rs).
pub const CLASS: &str = "intentic-browser";

#[derive(Default)]
pub struct Engine {
    process: process::Process,
    windows: Mutex<HashMap<String, window::Stands>>,
    pages: Mutex<HashMap<u32, page::Page>>,
    moved: moved::Moved,
    h264: openh264::H264,
    protected: protected::Protected,
    pub dangers: dangers::Dangers,
    sharing: sharing::Shares,
    /// The files and folders the person let into its container, by their real paths (container.rs `lets`).
    let_in: Mutex<Vec<PathBuf>>,
    fetches: Mutex<fetches::Fetches>,
    usage: usage::Usage,
    /// The state what the app keeps of it is in, where the system has one too and said which it is (vault.rs).
    state: Option<String>,
}

impl Engine {
    pub fn of(state: Option<String>) -> Self {
        Engine {
            state,
            ..Engine::default()
        }
    }

    /// Who sees the screen now.
    pub fn sharing(&self) -> Vec<sharing::Sharing> {
        self.sharing.shown()
    }
}

impl Engine {
    fn windows(&self) -> MutexGuard<'_, HashMap<String, window::Stands>> {
        self.windows.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn let_in(&self) -> MutexGuard<'_, Vec<PathBuf>> {
        self.let_in.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn fetches(&self) -> MutexGuard<'_, fetches::Fetches> {
        self.fetches.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn pages(&self) -> MutexGuard<'_, HashMap<u32, page::Page>> {
        self.pages.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// `work` on what is held of page `id`, while there is one. Never held while anything else of the browser's is asked.
fn with_page<T>(app: &AppHandle, id: u32, work: impl FnOnce(&mut page::Page) -> T) -> Option<T> {
    app.state::<Browser>().engine.pages().get_mut(&id).map(work)
}

fn send(app: &AppHandle, order: Order) {
    send_with(app, order, Vec::new());
}

fn send_with(app: &AppHandle, order: Order, bytes: Vec<u8>) {
    app.state::<Browser>().engine.process.send(order, bytes);
}

/// Whether the browser's windows are the engine's: it is started by the first that asks, which waits for it. Never on the
/// main thread.
pub fn is_up(app: &AppHandle) -> bool {
    process::is_up(app)
}

/// Whether it runs now, without starting it.
pub fn is_running(app: &AppHandle) -> bool {
    app.state::<Browser>().engine.process.is_running()
}

/// A page the engine draws: a window's own, or one of the web's or a sandbox's in it.
#[derive(Clone)]
pub struct Sheet {
    app: AppHandle,
    label: String,
    /// None for a window's own.
    id: Option<u32>,
}

/// The page the engine draws under this label.
pub fn sheet(app: &AppHandle, label: &str) -> Option<Sheet> {
    let engine = &app.try_state::<Browser>()?.inner().engine;
    let id = if engine.windows().contains_key(label) {
        None
    } else {
        let id = [pages::LABEL, crate::labels::DOCUMENT]
            .iter()
            .find_map(|of| label.strip_prefix(of)?.parse().ok())
            .or_else(|| editor::id_of(label))?;
        engine
            .pages()
            .get(&id)
            .is_some_and(|page| page.label == label)
            .then_some(())?;
        Some(id)
    };
    Some(Sheet {
        app: app.clone(),
        label: label.to_string(),
        id,
    })
}

impl Sheet {
    pub fn label(&self) -> &str {
        &self.label
    }

    pub fn app(&self) -> &AppHandle {
        &self.app
    }

    /// The window it is in.
    pub fn window(&self) -> Option<String> {
        match self.id {
            None => Some(self.label.clone()),
            Some(id) => with_page(&self.app, id, |page| page.window.clone()),
        }
    }

    /// To the window page `host` is of, with all it shows.
    pub fn go_to(&self, host: &Sheet) {
        let (Some(page), Some(window)) = (self.id, host.window()) else {
            return;
        };
        with_page(&self.app, page, |page| page.window.clone_from(&window));
        send(&self.app, Order::Rehost { page, window });
    }

    /// Its number, for one that is a tab's or a sandbox's.
    pub fn id(&self) -> Option<u32> {
        self.id
    }

    pub fn eval(&self, script: &str) {
        match self.id {
            Some(id) => page::eval(&self.app, id, script),
            None => send(
                &self.app,
                Order::Tell {
                    window: self.label.clone(),
                    script: script.to_string(),
                },
            ),
        }
    }

    /// Tells the app's own page of a window `event`, as Tauri would (window.rs `SHIM`).
    pub fn say(&self, event: &str, said: &impl Serialize) {
        match serde_json::to_string(said) {
            Ok(said) => self.eval(&window::told(event, &said)),
            Err(error) => eprintln!("intentic: {event} could not be said: {error}"),
        }
    }

    pub fn go(&self, url: &str) {
        if let Some(id) = self.id {
            page::go(&self.app, id, url);
        }
    }

    pub fn step(&self, step: Step) {
        use intentic_browser_wire::Step as To;
        if let Some(page) = self.id {
            let step = match step {
                Step::Back => To::Back,
                Step::Forward => To::Forward,
                Step::Reload => To::Reload,
                Step::Stop => To::Stop,
            };
            send(&self.app, Order::Step { page, step });
        }
    }

    /// Marks `text` wherever it stands in it, and goes to one of them: a `step` on from the last, or anew.
    pub fn find(&self, text: &str, step: Option<Way>) {
        if let Some(page) = self.id {
            let (text, back) = (text.to_string(), step == Some(Way::Back));
            send(&self.app, Order::Find { page, text, back });
        }
    }

    pub fn find_end(&self) {
        if let Some(page) = self.id {
            send(&self.app, Order::FindEnd { page });
        }
    }

    pub fn reset_zoom(&self) {
        if let Some(page) = self.id {
            send(&self.app, Order::ResetZoom { page });
        }
    }

    pub fn close(&self) {
        match self.id {
            Some(id) => page::close(&self.app, id),
            None => window::close(&self.app, &self.label),
        }
    }

    pub fn focus(&self) {
        send(
            &self.app,
            match self.id {
                Some(page) => Order::KeysTo { page },
                None => Order::Keyboard {
                    window: self.label.clone(),
                },
            },
        );
    }

    /// Runs `body`, that of an async function answering text, in its document and a world of its own named `world`.
    pub fn run(&self, world: &str, body: String, said: pages::Ran) {
        if let Some(id) = self.id {
            page::run(&self.app, id, world, body, said);
        }
    }

    /// Runs a user script (scripts.rs `run`).
    pub fn run_script(
        &self,
        world: String,
        say: Option<String>,
        sources: Vec<String>,
        last: Option<scripts::Last>,
    ) {
        if let Some(id) = self.id {
            page::run_script(&self.app, id, world, say, sources, last);
        }
    }

    /// What it shows now, as a JPEG.
    pub async fn picture(&self) -> Option<Vec<u8>> {
        use base64::Engine;
        let given = json!({ "format": "jpeg", "quality": 85 });
        let taken = self.call("Page.captureScreenshot", given).await.ok()?;
        base64::engine::general_purpose::STANDARD
            .decode(taken["data"].as_str()?)
            .ok()
    }

    /// Whether nothing was heard from it since what it shows came. Once something was, it stays one that may be heard: the
    /// engine does not say when it fell silent, and between two songs it is silent too.
    pub fn is_quiet(&self) -> bool {
        self.id.is_some_and(|id| {
            let is_heard = with_page(&self.app, id, |page| page.is_heard);
            is_heard == Some(false)
        })
    }

    /// Whether the person can see it: its window is on screen, and nothing else in front there.
    pub fn is_seen(&self) -> bool {
        let window = match self.id {
            None => Some(self.label.clone()),
            Some(id) => self
                .app
                .state::<Browser>()
                .with_host_of(id, |label, host| host.shows(id).then(|| label.to_string()))
                .flatten(),
        };
        window.is_some_and(|window| {
            crate::seams::screen().shows(&window) && window::sight(&self.app, &window).seen
        })
    }

    /// One call of the engine's DevTools protocol to it.
    pub async fn call(&self, method: &str, given: Value) -> Result<Value, String> {
        let id = self.id.ok_or("That page has none of it.")?;
        protocol::call(&self.app, id, protocol::PAGE, method, given)
            .heard()
            .await
    }
}

/// How long the engine may take to say which keys it holds.
const LISTS_WITHIN: Duration = Duration::from_secs(5);

impl Sheet {
    /// The sign-ins sites tied to a key of the browser's, in the session this page is in, as the engine writes them down
    /// (`Network.DeviceBoundSession`).
    pub async fn bound_sessions(&self) -> Result<Vec<Value>, String> {
        let id = self.id.ok_or("That page has none of it.")?;
        let (say, heard) = tokio::sync::oneshot::channel();
        with_page(&self.app, id, |page| page.bound = Some(say));
        let method = "Network.enableDeviceBoundSessions";
        self.call(method, json!({ "enable": true })).await?;
        let said = tokio::time::timeout(LISTS_WITHIN, heard).await;
        // It would tell of every one that comes and goes, for as long as the page is there.
        self.call(method, json!({ "enable": false })).await?;
        let Ok(Ok(mut said)) = said else {
            return Err("The browser did not say which sign-ins it holds a key for.".into());
        };
        match said["sessions"].take() {
            Value::Array(sessions) => Ok(sessions),
            _ => Ok(Vec::new()),
        }
    }
}

/// Opens the page numbered `id` in `host`'s window, on `url` as soon as what it is to begin with is there.
pub fn open(app: &AppHandle, host: &Sheet, id: u32, kind: Kind, url: &str) -> Sheet {
    page::open(app, &host.label, id, kind, url);
    Sheet {
        app: app.clone(),
        label: page::label(id, kind),
        id: Some(id),
    }
}

/// The sandboxes' pages there are.
pub fn editors(app: &AppHandle) -> Vec<Sheet> {
    let browser = app.state::<Browser>();
    let pages = browser.engine.pages();
    pages
        .iter()
        .filter(|(_, page)| page.is_editor())
        .map(|(id, page)| Sheet {
            app: app.clone(),
            label: page.label.clone(),
            id: Some(*id),
        })
        .collect()
}

/// Page `id` stays on `site`, or goes where it likes: said again wherever it goes (pinned_site.rs).
pub fn hold(app: &AppHandle, id: u32, site: Option<String>) {
    if with_page(app, id, |_| ()).is_some() {
        send(app, Order::Hold { page: id, site });
    }
}

/// The app ends, and the engine before it.
pub fn end(app: &AppHandle) {
    process::end(app);
}

/* WHAT THE LOOKS, THE BLOCKER AND THE SCRIPTS ASK OF IT. */

pub use page::{begins, begins_anew, disguise, handed, hear as hear_script, retell, say_to};

/// Whether the engine asks about each thing a page asks for, and which sites' pages have other sites' cookies.
pub fn tell_blocker(app: &AppHandle) {
    let browser = app.state::<Browser>();
    let (on, kept, private) = {
        let blocker = browser.blocker();
        let [kept, private] = [false, true].map(|private| blocker.open_to_others(private));
        (blocker.is_needed(), kept, private)
    };
    let accounts = browser.accounts().list().to_vec().into_iter();
    let accounts = accounts.map(|account| Profile::Account(account.id));
    send(app, Order::Judge { on });
    for profile in accounts.chain([Profile::Web]) {
        let open = kept.clone();
        send(app, Order::Others { profile, open });
    }
    let (profile, open) = (Profile::Private, private);
    send(app, Order::Others { profile, open });
}

/// Whether an engine runs that takes from the disk what account `id` kept, which was taken away.
pub fn forgets(app: &AppHandle, id: u32) -> bool {
    let profile = Profile::Account(id);
    send(app, Order::Forget { profile });
    is_running(app)
}

/// What the engine draws itself, told again where the reader's look changed.
pub fn tell_shades(app: &AppHandle) {
    if is_running(app) {
        window::tell_shades(app);
    }
}

/// The keys that are the browser's, told again where a sandbox came or went (keys.rs, `is_taken`).
pub fn tell_keys(app: &AppHandle) {
    if is_running(app) {
        window::tell_keys(app);
    }
}

/* WHAT IT SAYS. */

fn heard(app: &AppHandle, word: Word, bytes: Vec<u8>) {
    match word {
        Word::Up { chromium, speaks } => process::came_up(app, &chromium, speaks),
        Word::Window {
            window,
            area,
            scale,
            visible,
            maximized,
            minimized,
            fullscreen,
            active,
        } => window::stands(
            app,
            &window,
            window::Stands {
                area,
                scale,
                shown: visible,
                maximized,
                minimized,
                fullscreen,
                active,
            },
        ),
        // Those of a run that ends to begin again come back with their tabs (process.rs `came_down`).
        Word::WindowGone { .. } if process::is_beginning_again(app) => {}
        Word::WindowGone { window } => window::gone(app, &window),
        Word::WindowLink { window, url } => window::link(app, &window, url),
        Word::WindowDropped { window, files } => {
            let files = files.into_iter().map(Into::into).collect();
            drops::open(app, Onto::Host(window), files);
        }
        Word::Processes { pages } => usage::heard(app, pages),
        Word::Stray { profile, url } => notified::stray(app, profile, &url),
        Word::Ask { ask, about } => asked(app, ask, about, bytes),
        word => page::heard(app, word, bytes),
    }
}

fn answer(app: &AppHandle, ask: u64, reply: Reply) {
    answer_with(app, ask, reply, Vec::new());
}

fn answer_with(app: &AppHandle, ask: u64, reply: Reply, bytes: Vec<u8>) {
    send_with(app, Order::Answer { ask, reply }, bytes);
}

/// Each is answered once, at the latest when its page is gone: the engine holds what it asked about until then.
fn asked(app: &AppHandle, ask: u64, about: About, bytes: Vec<u8>) {
    match about {
        About::Asset { window, path } => window::asset(app, ask, &window, &path),
        About::File { page, path } => page::asset(app, ask, page, &path),
        About::Call { window, command } => window::called(app, ask, &window, command, bytes),
        About::Popup { page, url, size } => {
            let yes = page::may_pop(app, page, &url, size);
            if yes {
                // It has nobody to answer once that page has gone.
                app.state::<Browser>().stands().busy(page);
            }
            answer(
                app,
                ask,
                Reply {
                    yes,
                    ..Reply::default()
                },
            );
        }
        About::Menu {
            page,
            under,
            theirs,
        } => page::menu(app, ask, page, under, theirs),
        About::Request {
            page,
            popup,
            url,
            from,
            kind,
            method,
            origin,
        } => {
            let asked = page::Asked {
                popup,
                url,
                from,
                kind,
                method,
                origin,
            };
            page::judged(app, ask, page, asked);
        }
        About::Permission {
            page,
            origin,
            wants,
        } => page::may(app, ask, page, origin, &wants),
        About::Files { page, many, folder } => picks::asked(app, ask, page, many, folder),
        About::Download { page, url, name } => page::downloads(app, ask, page, &url, &name),
        About::Print {
            page: id,
            print,
            title,
            pdf,
            by_hand,
            popup: _,
        } => {
            let asked = prints::Asked {
                id,
                print,
                title,
                pdf,
                by_hand,
            };
            prints::asked(app, ask, asked);
        }
        About::Login {
            page, host, proxy, ..
        } => {
            let to = app.clone();
            let answer = move |given: Option<logins::Given>| {
                let yes = given.is_some();
                let (text, password) = given.map(|given| (given.name, given.password)).unzip();
                let reply = Reply {
                    yes,
                    text,
                    password,
                    ..Reply::default()
                };
                send(&to, Order::Answer { ask, reply });
            };
            logins::asked(app, page, &host, proxy, Box::new(answer));
        }
    }
}
