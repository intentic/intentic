//! HOW PAGES LOOK HERE (2026-12-23, docs/architecture/browser.md): a site with no dark look of its own is shown in one, by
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
        let chosen = std::fs::read(&file)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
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
    let dark = match app.state::<AppState>().ui_mode() {
        Some(mode) => mode == Mode::Dark,
        // Nothing announced yet: as the system is, which Tauri says of a window alone.
        None => app
            .windows()
            .values()
            .next()
            .is_some_and(|window| matches!(window.theme(), Ok(tauri::Theme::Dark))),
    };
    on(when, dark)
}

/// What a page's script is told: the package's `Settings`.
fn settings(app: &AppHandle, private: bool) -> Value {
    let sites = app.state::<Browser>().looks().chosen.sites.all(private);
    json!({ "dark": { "on": all(app), "sites": sites } })
}

/// The colours a page at `address` is told its reader likes: what a site with two looks goes by. None leaves it the
/// system's.
fn scheme(app: &AppHandle, address: &str, private: bool) -> Option<&'static str> {
    let site = site_of(address)?;
    let told = app
        .state::<Browser>()
        .looks()
        .chosen
        .sites
        .of(&site, private);
    match told {
        Some(dark) => Some(if dark { "dark" } else { "light" }),
        None => all(app).then_some("dark"),
    }
}

/// What a light page made dark is laid on where it says nothing itself (`GROUND`, page-looks/src/dark/curves.ts).
const GROUND: &str = "#1f1f1f";

/// The colour the page at `address` comes on, where it is to be shown in the dark: what is seen there until it has.
pub fn ground(app: &AppHandle, address: &str, private: bool) -> Option<&'static str> {
    (scheme(app, address, private) == Some("dark")).then_some(GROUND)
}

/// The script as a page begun now runs it. None where the app is served by the dev server, which its bundle is not in.
fn script(app: &AppHandle, private: bool) -> Option<String> {
    let asset = app.asset_resolver().get("page/looks.js".into())?;
    let script = std::str::from_utf8(asset.bytes()).ok()?;
    // Once to a document: a second engine in it would keep the colours the first is told to drop.
    Some(format!(
        "if (globalThis.intenticLooksTold === undefined) {{\nglobalThis.intenticLooks = {};\n{script}\n}}",
        settings(app, private)
    ))
}

/// Puts the script into tab `id`'s page, just made, for every document it begins and every frame of one.
pub fn page_up(app: &AppHandle, page: &Webview, id: u32, private: bool) {
    if let Some(script) = script(app, private) {
        native::put(app, page, id, private, script);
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
        let page = app.get_webview(&pages::label(id));
        if let (Some(page), Some(script)) = (page, script(app, private)) {
            let told = format!(
                "globalThis.intenticLooksTold?.({});",
                settings(app, private)
            );
            native::retell(app, &page, id, private, script, told);
        }
    }
    let labels: Vec<String> = app.state::<Browser>().hosts().keys().cloned().collect();
    for label in labels {
        super::tell(app, &label);
    }
}

/// Intentic itself turned light or dark.
pub fn mode_changed(app: &AppHandle) {
    let follows = app
        .try_state::<Browser>()
        .is_some_and(|browser| browser.looks().when() == When::App);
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
        let tab = host.tabs.get(host.tabs.active()?)?;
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
    /// A link to another site was pressed, and the press may yet be a click.
    Toward {
        url: String,
    },
    /// A link was pressed to be opened beside the page: behind it, or in front.
    Open {
        url: String,
        front: bool,
    },
}

/// Tab `id`'s page said `text`; `answer` runs a line of script in the very world that said it.
fn heard(app: &AppHandle, id: u32, text: &str, answer: impl FnOnce(String) + Send + 'static) {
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
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let hidden = blocker::hidden(&app, &page, private, url).await;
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
                blocker::hidden_anywhere(app, page, private, &url, &classes, &ids)
            });
        }
        Word::Stopped {
            id: number,
            url,
            pictures,
            frames,
        } => {
            answer_by(app, id, number, answer, move |app, page, private| {
                blocker::stopped(app, page, private, &url, pictures, frames)
            });
        }
    }
}

/// Answers question `number` of tab `id`'s page with what `find` makes of the page, off the thread that heard it.
fn answer_by(
    app: &AppHandle,
    id: u32,
    number: u64,
    answer: impl FnOnce(String) + Send + 'static,
    find: impl FnOnce(&AppHandle, &str, bool) -> Option<Vec<String>> + Send + 'static,
) {
    let Some((page, private)) = shown_in(app, id) else {
        return;
    };
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let body = find(&app, &page, private).map(|found| json!(found).to_string());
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

/// The line that answers the script's question `number`.
fn given(number: u64, body: Option<&str>, kind: &str) -> String {
    format!(
        "globalThis.intenticLooksGive?.({number}, {}, {});",
        json!(body),
        json!(kind)
    )
}

/// Runs `line` in the script of tab `id`'s page.
pub fn say_to(app: &AppHandle, id: u32, line: String) {
    if let Some(page) = app.get_webview(&pages::label(id)) {
        native::say_to(&page, line);
    }
}

#[cfg(target_os = "linux")]
mod native {
    use super::{heard, SAY, WORLD};
    use std::cell::RefCell;
    use std::collections::HashMap;
    use tauri::{AppHandle, Webview};
    use webkit2gtk::{
        UserContentInjectedFrames, UserContentManagerExt, UserScript, UserScriptInjectionTime,
        WebViewExt,
    };

    thread_local! {
        /// The script each tab's pages begin with, to take back when another is to.
        static PUT: RefCell<HashMap<u32, UserScript>> = RefCell::default();
    }

    fn begin_with(view: &webkit2gtk::WebView, id: u32, script: &str) {
        let Some(manager) = view.user_content_manager() else {
            return;
        };
        let script = UserScript::for_world(
            script,
            UserContentInjectedFrames::AllFrames,
            UserScriptInjectionTime::Start,
            WORLD,
            &[],
            &[],
        );
        manager.add_script(&script);
        if let Some(before) = PUT.with_borrow_mut(|put| put.insert(id, script)) {
            manager.remove_script(&before);
        }
    }

    fn run(view: &webkit2gtk::WebView, line: &str) {
        view.call_async_javascript_function(
            line,
            None,
            Some(WORLD),
            None,
            None::<&gtk::gio::Cancellable>,
            |_| {},
        );
    }

    pub fn put(app: &AppHandle, page: &Webview, id: u32, _private: bool, script: String) {
        let (app, own) = (app.clone(), page.clone());
        let _ = page.with_webview(move |view| {
            let view = view.inner();
            let Some(manager) = view.user_content_manager() else {
                return;
            };
            manager.connect_script_message_received(Some(SAY), move |_, said| {
                let Some(text) = said.js_value().map(|text| text.to_string()) else {
                    return;
                };
                let page = own.clone();
                // WebKit runs a line in the page's own document alone: a frame of it that asks is not answered, and goes
                // without (page.ts `ask`). The numbers are no two documents' the same.
                heard(&app, id, &text, move |answer| {
                    let _ = page.with_webview(move |view| run(&view.inner(), &answer));
                });
            });
            manager.register_script_message_handler_in_world(SAY, WORLD);
            begin_with(&view, id, &script);
        });
    }

    pub fn retell(
        _app: &AppHandle,
        page: &Webview,
        id: u32,
        _private: bool,
        script: String,
        told: String,
    ) {
        let _ = page.with_webview(move |view| {
            let view = view.inner();
            begin_with(&view, id, &script);
            run(&view, &told);
        });
    }

    pub fn say_to(page: &Webview, line: String) {
        let _ = page.with_webview(move |view| run(&view.inner(), &line));
    }

    /// Tab `id` closed.
    pub fn gone(id: u32) {
        PUT.with_borrow_mut(|put| put.remove(&id));
    }
}

#[cfg(windows)]
pub(super) mod native;

#[cfg(not(any(windows, target_os = "linux")))]
mod native {
    use tauri::{AppHandle, Webview};

    pub fn put(_: &AppHandle, _: &Webview, _: u32, _: bool, _: String) {}
    pub fn retell(_: &AppHandle, _: &Webview, _: u32, _: bool, _: String, _: String) {}
    pub fn say_to(_: &Webview, _: String) {}
    pub fn gone(_: u32) {}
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
        assert!(read(r#"{"say":"other"}"#).is_err());
    }
}
