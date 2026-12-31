//! HOW PAGES LOOK HERE (2026-12-23): a site with no dark look of its own is shown in one, by
//! the engine of `@intentic/page-looks`. This file keeps what the person chose, puts the script into every page and every
//! frame of one before anything of theirs runs, and answers what it asks.
//!
//! - THE CHOICE is one for all sites (`When`) and one for each site that was told otherwise. It is written into the script,
//!   so a page is right in its first frame; a page that is up is told of a change and fades to it.
//! - A WORLD OF ITS OWN (`WORLD`), as Passwords and the user scripts have: the page sees neither the script nor its way out.
//! - A STYLESHEET OR PICTURE OF ANOTHER SITE'S, which a page may show and not read, is fetched here: without the person's
//!   cookies, only what is one, and never from this computer or its network for a page of the internet (`fetched`), so a page
//!   learns by it nothing that anyone could not fetch.

use super::by_site::{site_of, Sites};
use super::stands::{same, Stood};
use super::view::{self, View};
use super::{blocker, history, pages, Browser};
use crate::state::{AppState, Mode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use tauri::{AppHandle, Manager, Webview};

pub mod fetched;

pub const WORLD: &str = "intenticLooks";
pub const SAY: &str = "intenticLooksSay";

/// When a light site is shown in the dark, for one the person said nothing of.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum When {
    #[default]
    Never,
    /// While Intentic itself is dark.
    App,
    Always,
}

/// What a page looks like now, as its own script found it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Look {
    /// Dark by itself.
    Own,
    /// Made dark here.
    Ours,
    /// As it was made.
    Off,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
struct Chosen {
    #[serde(default)]
    dark: When,
    #[serde(default)]
    sites: Sites,
}

#[derive(Debug, Default)]
pub struct Looks {
    file: PathBuf,
    chosen: Chosen,
}

impl Looks {
    pub fn load(file: PathBuf) -> Self {
        let chosen = super::history::read(&file).unwrap_or_default();
        Looks { file, chosen }
    }

    pub fn when(&self) -> When {
        self.chosen.dark
    }

    fn turn(&mut self, when: When) -> Result<(), String> {
        let next = Chosen {
            dark: when,
            ..self.chosen.clone()
        };
        self.keep(next)
    }

    /// Says of `site` whether it is shown in the dark, `all` being what the others are.
    fn tell(&mut self, site: &str, dark: bool, all: bool, private: bool) -> Result<(), String> {
        let mut next = self.chosen.clone();
        if next.sites.tell(site, dark, all, private) {
            return self.keep(next);
        }
        self.chosen = next;
        Ok(())
    }

    fn keep(&mut self, next: Chosen) -> Result<(), String> {
        let bytes = serde_json::to_vec(&next).map_err(|error| error.to_string())?;
        history::save(&self.file, &bytes)
            .map_err(|error| format!("That could not be saved: {error}"))?;
        self.chosen = next;
        Ok(())
    }

    /// The last private window closed.
    pub fn private_gone(&mut self) {
        self.chosen.sites.private_gone();
    }
}

/// Whether `when` says yes, with Intentic in `mode`. Pure.
fn on(when: When, dark: bool) -> bool {
    match when {
        When::Never => false,
        When::App => dark,
        When::Always => true,
    }
}

/// Whether a site nothing was said of is shown in the dark now.
fn all(app: &AppHandle) -> bool {
    let when = app.state::<Browser>().looks().when();
    on(when, app.state::<AppState>().worn().mode == Mode::Dark)
}

/// What a page's script is told: the package's `Settings`.
fn settings(app: &AppHandle, private: bool) -> Value {
    let sites = app.state::<Browser>().looks().chosen.sites.all(private);
    json!({ "dark": { "on": all(app), "sites": sites } })
}

/// Whether the page at `address` is to be shown in the dark; none where neither its site nor every site was said so of.
fn dark(app: &AppHandle, address: &str, private: bool) -> Option<bool> {
    let site = site_of(address)?;
    let told = app
        .state::<Browser>()
        .looks()
        .chosen
        .sites
        .of(&site, private);
    told.or_else(|| all(app).then_some(true))
}

/// The colours a page at `address` is told its reader likes: what a site with two looks goes by. None leaves it the
/// system's, which on Intentic OS's screen is this app's own light.
pub(super) fn scheme(app: &AppHandle, address: &str, private: bool) -> Option<&'static str> {
    match dark(app, address, private) {
        Some(dark) => Some(if dark { "dark" } else { "light" }),
        None if crate::machine::kiosk() => Some(app.state::<AppState>().worn().mode.id()),
        None => None,
    }
}

/// What a light page made dark is laid on where it says nothing itself (`GROUND`, page-looks/src/dark/curves.ts).
const GROUND: &str = "#1f1f1f";

/// The colour the page at `address` comes on, where it is to be shown in the dark: what is seen there until it has.
pub fn ground(app: &AppHandle, address: &str, private: bool) -> Option<&'static str> {
    (dark(app, address, private) == Some(true)).then_some(GROUND)
}

/// The script as a page begun now runs it. None where the app is served by the dev server, which its bundle is not in.
pub(super) fn script(app: &AppHandle, private: bool) -> Option<String> {
    let asset = app.asset_resolver().get("page/looks.js".into())?;
    let script = std::str::from_utf8(asset.bytes()).ok()?;
    // Once to a window: a second engine in it would keep the colours the first is told to drop. A window may go on to
    // another document with the script in it (page.ts), which looks whether it has.
    Some(format!(
        "if (globalThis.intenticLooksTold === undefined) {{\nglobalThis.intenticLooks = {};\n{script}\n}} else {{\nglobalThis.intenticLooksHeard?.();\n}}",
        settings(app, private)
    ))
}

/// The script tab `id`'s page, just made, begins with. The first document of it is given back what it had where the tab let
/// go of its page (stands.rs), and says so as it begins ([`heard`]).
pub(super) fn first(app: &AppHandle, id: u32, private: bool) -> Option<String> {
    let script = script(app, private)?;
    let address = shown_in(app, id).map(|(address, _)| address);
    let comes = address.and_then(|address| {
        let browser = app.state::<Browser>();
        let comes = browser.stands().comes(id, &address);
        comes
    });
    Some(match comes {
        Some(comes) => {
            format!("if (window.top === window) globalThis.intenticCame = {comes};\n{script}")
        }
        None => script,
    })
}

/// Puts the script into tab `id`'s page, just made, for every document it begins and every frame of one.
pub fn page_up(app: &AppHandle, page: &Webview, id: u32, private: bool) {
    if let Some(script) = first(app, id, private) {
        native::put(app, page, id, private, script);
    }
}

fn retell_one(app: &AppHandle, id: u32, private: bool) {
    let page = view::of(app, &pages::label(id));
    if let (Some(page), Some(script)) = (page, script(app, private)) {
        let told = format!(
            "globalThis.intenticLooksTold?.({});",
            settings(app, private)
        );
        match page {
            View::Webview(page) => native::retell(app, &page, id, private, script, told),
            #[cfg(target_os = "linux")]
            View::Engine(_) => super::engine::retell(app, id, private, &script, &told),
        }
    }
}

/// Every page there is, and each it begins from now on, is as was just chosen.
fn retell(app: &AppHandle) {
    let private: Vec<(u32, bool)> = app
        .state::<Browser>()
        .hosts()
        .values()
        .flat_map(|host| {
            let private = host.private.is_some();
            host.tabs.list().iter().map(move |tab| (tab.id, private))
        })
        .collect();
    for (id, private) in private {
        retell_one(app, id, private);
    }
    let labels: Vec<String> = app.state::<Browser>().hosts().keys().cloned().collect();
    for label in labels {
        super::tell(app, &label);
    }
}

/// Intentic itself is in another look, light or dark.
pub fn app_changed(app: &AppHandle) {
    let follows = app
        .try_state::<Browser>()
        .is_some_and(|browser| browser.looks().when() == When::App || crate::machine::kiosk());
    if follows {
        retell(app);
    }
}

/// Chooses for every site nothing was said of.
pub fn choose(app: &AppHandle, when: When) -> Result<(), String> {
    app.state::<Browser>().looks().turn(when)?;
    retell(app);
    Ok(())
}

/// Turns the site in front of `label` dark, or as it was made: the other of what it is where nothing says which.
pub fn turn_site(app: &AppHandle, label: &str, dark: Option<bool>) -> Result<(), String> {
    let browser = app.state::<Browser>();
    let front = browser.hosts().get(label).and_then(|host| {
        let tab = host.site()?;
        Some((tab.url.clone(), tab.look, host.private.is_some()))
    });
    let (address, look, private) = front.ok_or("There is no page in front.")?;
    let site = site_of(&address).ok_or("This page is not a site's.")?;
    let all = all(app);
    let is_dark = match look {
        Some(look) => look != Look::Off,
        None => browser
            .looks()
            .chosen
            .sites
            .of(&site, private)
            .unwrap_or(all),
    };
    browser
        .looks()
        .tell(&site, dark.unwrap_or(!is_dark), all, private)?;
    retell(app);
    Ok(())
}

/* WHAT A PAGE'S SCRIPT SAYS. */

#[derive(Debug, Deserialize)]
#[serde(tag = "say", rename_all = "lowercase")]
enum Word {
    Look {
        look: Look,
    },
    Fetch {
        id: u64,
        what: fetched::What,
        url: String,
    },
    /// What to hide at its address (blocker.rs).
    Hide {
        id: u64,
        url: String,
    },
    /// Which of what it met is to be hidden on any site.
    Classes {
        id: u64,
        url: String,
        classes: Vec<String>,
        ids: Vec<String>,
    },
    /// Which of what it has nothing to show for it was not let have.
    Stopped {
        id: u64,
        url: String,
        pictures: Vec<String>,
        frames: Vec<String>,
    },
    /// How to tell its site no where that asks about cookies (blocker/consent.rs): `top` for the page itself, not a frame.
    Cookies {
        id: u64,
        url: String,
        top: bool,
    },
    /// What a piece of script comes to in the page's own world, by which some notices alone take an answer.
    Run {
        id: u64,
        code: String,
        top: bool,
    },
    /// A press takes it on without loading, and what comes next is on its way, or is there.
    Moves {
        on: bool,
    },
    /// Its site asked about cookies and was told no.
    Refused,
    /// What the person took out of its site's pages by hand (hidden.rs), and whether they are at it.
    Hidden {
        id: u64,
        url: String,
    },
    /// They pointed at this; `instead` of what went last, which was a part of what they meant.
    Hides {
        at: String,
        frees: bool,
        instead: bool,
    },
    /// They want to point at nothing more.
    Picked,
    /// A link to another site was pressed, and the press may yet be a click.
    Toward {
        url: String,
    },
    /// A link was pressed to be opened beside the page: behind it, or in front.
    Open {
        url: String,
        front: bool,
    },
    /// Whether it is one to read, an article say, which can be read as a document (reading.rs).
    Reads {
        page: String,
        yes: bool,
    },
    /// What it is written in: the language it says, and some of its words (translate.rs).
    Written {
        page: String,
        lang: Option<String>,
        text: String,
    },
    /// Some of its words, to put into the person's language.
    Translate {
        id: u64,
        turn: u64,
        texts: Vec<super::translate::Text>,
    },
    /// What its site has for the bar (bar.rs).
    Bar {
        page: String,
        items: Vec<super::bar::Shortcut>,
    },
    /// How it stands now (stands.rs), and whether something typed in it was not sent.
    Stands {
        page: String,
        stood: Stood,
        unsent: bool,
    },
}

/// Told whether what was run came to something.
type Then = Box<dyn FnOnce(bool) + Send>;

/// Tab `id`'s page said `text`; `answer` hands what it is given ([`given`]) back to the very document that said it, and `run`
/// runs script in the world of the page's own: the page itself where the flag says so, or the frame that said it.
pub(super) fn heard(
    app: &AppHandle,
    id: u32,
    text: &str,
    answer: impl FnOnce(String) + Send + 'static,
    run: impl FnOnce(String, bool, Then),
) {
    let Ok(word) = serde_json::from_str::<Word>(text) else {
        return;
    };
    let browser = app.state::<Browser>();
    match word {
        Word::Look { look } => {
            let told = browser.with_host_of(id, |label, host| {
                let tab = host.tabs.get_mut(id)?;
                let changed = tab.look.replace(look) != Some(look);
                changed.then(|| label.to_string())
            });
            if let Some(label) = told.flatten() {
                super::tell(app, &label);
            }
        }
        Word::Open { url, front } => {
            // Off the page's own event, as every tab it asks for is.
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                super::opened_from(&app, id, &url, front);
            });
        }
        Word::Reads { page, yes } => {
            let told = browser.with_host_of(id, |label, host| {
                let tab = host.tabs.get_mut(id).filter(|tab| same(&tab.url, &page))?;
                let changed = std::mem::replace(&mut tab.readable, yes) != yes;
                changed.then(|| label.to_string())
            });
            if let Some(label) = told.flatten() {
                super::tell(app, &label);
            }
        }
        Word::Moves { on } => {
            let told = browser.with_host_of(id, |label, host| {
                let tab = host.tabs.get_mut(id)?;
                // One that loads by now says so itself.
                let on = on && !tab.loading;
                let changed = std::mem::replace(&mut tab.moving, on) != on;
                changed.then(|| label.to_string())
            });
            if let Some(label) = told.flatten() {
                super::tell(app, &label);
            }
        }
        Word::Written { page, lang, text } => super::translate::written(app, id, page, lang, text),
        Word::Translate {
            id: number,
            turn,
            texts,
        } => super::translate::asked(app, id, turn, texts, move |made| {
            let body = made.map(|made| json!(made).to_string());
            answer(given(number, body.as_deref(), ""));
        }),
        Word::Bar { page, items } => super::bar::named(app, id, &page, items),
        Word::Stands {
            page,
            stood,
            unsent,
        } => {
            // Of a private window nothing is kept.
            if shown_in(app, id).is_none_or(|(_, private)| private) {
                return;
            }
            let (new, came) = {
                let mut stands = browser.stands();
                (stands.said(id, page, stood, unsent), stands.came(id))
            };
            if new {
                super::save_later(app);
            }
            // It has what it was given, which is not for the pages after it.
            if came {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    retell_one(&app, id, false);
                });
            }
        }
        Word::Toward { url } => {
            if let Some((_, private)) = shown_in(app, id) {
                blocker::toward(app, id, private, &url);
            }
        }
        Word::Fetch {
            id: number,
            what,
            url,
        } => {
            let Some((page, private)) = shown_in(app, id) else {
                return;
            };
            tauri::async_runtime::spawn(async move {
                let found = fetched::fetched(what, &url, &page, private).await;
                answer(match &found {
                    Some(found) => given(number, Some(&found.body), &found.kind),
                    None => given(number, None, ""),
                });
            });
        }
        Word::Hide { id: number, url } => {
            let Some((page, private)) = shown_in(app, id) else {
                return;
            };
            let tells = blocker::tells(app, &pages::label(id));
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let hidden = blocker::hidden(&app, &page, private, url, tells).await;
                let body = hidden.map(|hidden| hidden.to_string());
                answer(given(number, body.as_deref(), ""));
            });
        }
        Word::Classes {
            id: number,
            url,
            classes,
            ids,
        } => {
            answer_by(app, id, number, answer, move |app, page, private| {
                let met = blocker::hidden_anywhere(app, page, private, &url, &classes, &ids)?;
                Some(met.to_string())
            });
        }
        Word::Stopped {
            id: number,
            url,
            pictures,
            frames,
        } => {
            answer_by(app, id, number, answer, move |app, page, private| {
                let stopped = blocker::stopped(app, page, private, &url, pictures, frames)?;
                Some(json!(stopped).to_string())
            });
        }
        Word::Cookies {
            id: number,
            url,
            top,
        } => {
            answer_by(app, id, number, answer, move |app, page, private| {
                blocker::consent::rules(app, page, private, &url, top)
            });
        }
        Word::Run {
            id: number,
            code,
            top,
        } => run(
            code,
            top,
            Box::new(move |is_so| answer(given(number, Some(&is_so.to_string()), ""))),
        ),
        Word::Refused => blocker::refused(app, id),
        Word::Hidden { id: number, url } => {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let gone = super::hidden::begins(&app, id, &url).await;
                answer(given(number, gone.as_deref(), ""));
            });
        }
        Word::Hides { at, frees, instead } => {
            super::hidden::pointed(app, id, super::hidden::Gone::new(at, frees), instead);
        }
        Word::Picked => super::hidden::over(app, id),
    }
}

/// Answers question `number` of tab `id`'s page with the JSON `find` makes of the page, off the thread that heard it.
fn answer_by(
    app: &AppHandle,
    id: u32,
    number: u64,
    answer: impl FnOnce(String) + Send + 'static,
    find: impl FnOnce(&AppHandle, &str, bool) -> Option<String> + Send + 'static,
) {
    let Some((page, private)) = shown_in(app, id) else {
        return;
    };
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let body = find(&app, &page, private);
        answer(given(number, body.as_deref(), ""));
    });
}

/// The page tab `id` shows, and whether that is a private window's.
fn shown_in(app: &AppHandle, id: u32) -> Option<(String, bool)> {
    app.state::<Browser>().with_host_of(id, |_, host| {
        let address = host.tabs.get(id).map(|tab| tab.url.clone());
        (address.unwrap_or_default(), host.private.is_some())
    })
}

/// The answer to the script's question `number`: what its `intenticLooksGive` takes, in a list.
fn given(number: u64, body: Option<&str>, kind: &str) -> String {
    json!([number, body, kind]).to_string()
}

/// What the engine's `Runtime.evaluate` is given to say whether `code` comes to something ([`is_so`]). Pure.
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
pub(super) fn whether(code: &str) -> Value {
    let line = format!("(async () => !!(await ({code})))()");
    json!({ "expression": line, "awaitPromise": true, "returnByValue": true })
}

/// What it answered. Pure.
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
pub(super) fn is_so(ran: &Value) -> bool {
    ran["exceptionDetails"].is_null() && ran["result"]["value"] == true
}

/// Runs `line` in the script of tab `id`'s page.
pub fn say_to(app: &AppHandle, id: u32, line: String) {
    match view::of(app, &pages::label(id)) {
        Some(View::Webview(page)) => native::say_to(&page, line),
        #[cfg(target_os = "linux")]
        Some(View::Engine(_)) => super::engine::say_to(app, id, &line),
        None => {}
    }
}

#[cfg(target_os = "linux")]
#[path = "looks/webkitgtk.rs"]
mod native;

#[cfg(windows)]
pub(super) mod native;

#[cfg(not(any(windows, target_os = "linux")))]
mod native {
    use tauri::{AppHandle, Webview};

    pub fn put(_: &AppHandle, _: &Webview, _: u32, _: bool, _: String) {}
    pub fn retell(_: &AppHandle, _: &Webview, _: u32, _: bool, _: String, _: String) {}
    pub fn say_to(_: &Webview, _: String) {}
    pub fn hush(_: &Webview) {}
    pub fn gone(_: u32) {}
}

/// `page` is let go of while its tab goes on. On the main thread.
pub fn hush(page: &View) {
    match page {
        View::Webview(page) => native::hush(page),
        // Nothing is heard of one that was closed (engine/page.rs `heard`).
        #[cfg(target_os = "linux")]
        View::Engine(_) => {}
    }
}

/// Tab `id` closed.
pub fn page_gone(app: &AppHandle, id: u32) {
    let _ = app.run_on_main_thread(move || native::gone(id));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn looks() -> (Looks, PathBuf) {
        let folder = std::env::temp_dir().join(format!("intentic-looks-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&folder).unwrap();
        (Looks::load(folder.join("looks.json")), folder)
    }

    #[test]
    fn a_choice_is_there_after_a_restart_and_a_private_one_is_not() {
        let (mut looks, folder) = looks();
        assert_eq!(looks.when(), When::Never);
        looks.turn(When::App).unwrap();
        looks.tell("a.test", true, false, false).unwrap();
        looks.tell("secret.test", true, false, true).unwrap();
        let again = Looks::load(folder.join("looks.json"));
        assert_eq!(again.when(), When::App);
        assert_eq!(again.chosen.sites.of("a.test", true), Some(true));
        let file = std::fs::read_to_string(folder.join("looks.json")).unwrap();
        assert!(!file.contains("secret"));
        assert_eq!(looks.chosen.sites.of("secret.test", true), Some(true));
        looks.private_gone();
        assert_eq!(looks.chosen.sites.of("secret.test", true), None);
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn with_the_app_is_dark_only_while_it_is() {
        assert!(!on(When::App, false));
        assert!(on(When::App, true));
        assert!(on(When::Always, false));
        assert!(!on(When::Never, true));
    }

    #[test]
    fn words_are_read_as_the_script_writes_them() {
        let read = |text: &str| serde_json::from_str::<Word>(text);
        assert!(matches!(
            read(r#"{"say":"moves","on":true}"#),
            Ok(Word::Moves { on: true })
        ));
        assert!(matches!(
            read(r#"{"say":"look","look":"ours"}"#),
            Ok(Word::Look { look: Look::Ours })
        ));
        assert!(matches!(
            read(r#"{"say":"fetch","id":4294967297,"what":"style","url":"https://a.test/x.css"}"#),
            Ok(Word::Fetch {
                id: 4_294_967_297,
                what: fetched::What::Style,
                ..
            })
        ));
        assert!(matches!(
            read(r#"{"say":"open","url":"https://a.test/","front":false}"#),
            Ok(Word::Open { front: false, .. })
        ));
        assert!(matches!(
            read(
                r#"{"say":"stands","page":"https://a.test/","stood":{"scroll":[0,40],"parts":[],"fields":[{"at":"a","value":"b"}]},"unsent":true}"#
            ),
            Ok(Word::Stands { unsent: true, .. })
        ));
        assert!(matches!(
            read(r#"{"say":"reads","page":"https://a.test/","yes":true}"#),
            Ok(Word::Reads { yes: true, .. })
        ));
        assert!(matches!(
            read(r#"{"say":"translate","id":3,"turn":1,"texts":[{"text":"Ja","marked":false}]}"#),
            Ok(Word::Translate { turn: 1, .. })
        ));
        assert!(matches!(
            read(r#"{"say":"written","page":"https://a.test/","lang":null,"text":"Ja"}"#),
            Ok(Word::Written { lang: None, .. })
        ));
        assert!(matches!(
            read(r#"{"say":"cookies","id":1,"url":"https://a.test/","top":true}"#),
            Ok(Word::Cookies { top: true, .. })
        ));
        assert!(matches!(
            read(r#"{"say":"run","id":2,"code":"(() => true)()","top":false}"#),
            Ok(Word::Run { top: false, .. })
        ));
        assert!(matches!(read(r#"{"say":"refused"}"#), Ok(Word::Refused)));
        assert!(matches!(
            read(r#"{"say":"hidden","id":4,"url":"https://a.test/"}"#),
            Ok(Word::Hidden { id: 4, .. })
        ));
        assert!(matches!(
            read(r##"{"say":"hides","at":"#chat","frees":true,"instead":false}"##),
            Ok(Word::Hides { frees: true, .. })
        ));
        assert!(matches!(read(r#"{"say":"picked"}"#), Ok(Word::Picked)));
        assert!(read(r#"{"say":"other"}"#).is_err());
    }
}
