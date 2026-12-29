//! EXTENSIONS IN INTENTIC BROWSER (2026-12-22): the ones people have in Chrome and Edge, added from the page either store
//! has for them: by Chrome's own button there (extensions/store.rs), and beside Edge's page, whose button is dead in any
//! browser but its own. Both stores send an extension to whatever asks. What a person adds is kept beside the browser's own
//! files, one folder a version, and loaded into the engine from there (extensions/loader.rs), which runs it and keeps its
//! data.
//!
//! - An extension is added after the person has read what it reaches, and its maker's signature was checked
//!   (extensions/package.rs).
//! - Each is asked after once a day, and a newer version takes the older one's place by itself. One that reaches further
//!   than what was agreed to waits for the person.
//! - The list here is what holds. The engine lets go of an extension by itself at times, and is given it again before it is
//!   opened or turned on.
//! - Windows only: WebKitGTK runs none that a store has.
//! - One more is the app's own, which nobody added and no list has (blocker/third_party.rs).

#[cfg(any(windows, test))]
mod fitted;
pub(super) mod loader;
mod package;
#[cfg(windows)]
pub mod popup;
#[cfg(any(windows, test))]
pub mod store;

use super::scripts::is_file_name;
use super::view::View;
use super::{accounts, act_on, address, history, now, pages, Act, Browser, Place};
use loader::Turn;
use package::Reach;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Manager, Url, Webview};

pub const EVENT: &str = "browser://extensions";

/// How long after one look for newer versions the next is.
const LOOK_EVERY_MS: u64 = 24 * 60 * 60 * 1000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Store {
    Chrome,
    Edge,
}

impl Store {
    /// Where the store sends extension `id` from, or says which version it has of it, `said` newer than what we hold.
    fn ask(self, id: &str, want: &str, version: Option<&str>) -> String {
        let engine = env_version();
        let held = version.map_or_else(String::new, |version| format!("%26v%3D{version}"));
        match self {
            Store::Chrome => format!(
                "https://clients2.google.com/service/update2/crx?response={want}&prodversion={engine}&acceptformat=crx3&x=id%3D{id}{held}%26uc"
            ),
            Store::Edge => format!(
                "https://edge.microsoft.com/extensionwebstorebase/v1/crx?response={want}&prodversion={engine}&x=id%3D{id}{held}%26installsource%3Dondemand%26uc"
            ),
        }
    }
}

/// The engine's own version, which a store reads to send an extension that runs on it.
fn env_version() -> String {
    #[cfg(windows)]
    {
        static VERSION: std::sync::OnceLock<String> = std::sync::OnceLock::new();
        VERSION
            .get_or_init(|| tauri::webview_version().unwrap_or_default())
            .clone()
    }
    #[cfg(not(windows))]
    String::new()
}

/// One extension the person added.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Kept {
    id: String,
    store: Store,
    version: String,
    on: bool,
    /// What the person agreed to.
    reach: Reach,
    /// A newer version is there that reaches further.
    #[serde(default)]
    waiting: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Written {
    list: Vec<Kept>,
    /// Taken away while no page was open to take them out of the engine.
    gone: Vec<String>,
    looked: u64,
}

#[derive(Debug, Default)]
pub struct Extensions {
    folder: PathBuf,
    now: Written,
    /// The engine was told what is here, once a run.
    settled: AtomicBool,
}

impl Extensions {
    pub fn load(folder: PathBuf) -> Self {
        let mut now: Written = std::fs::read(folder.join("list.json"))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        // It may have come with a backup, and both are the names of folders.
        now.list
            .retain(|kept| is_file_name(&kept.id) && is_file_name(&kept.version));
        now.gone.retain(|id| is_file_name(id));
        Extensions {
            folder,
            now,
            settled: AtomicBool::new(false),
        }
    }

    fn at(&self, id: &str, version: &str) -> PathBuf {
        self.folder.join(id).join(version)
    }

    fn get(&self, id: &str) -> Option<&Kept> {
        self.now.list.iter().find(|one| one.id == id)
    }

    /// Changes the list, on disk before it holds here.
    fn change(&mut self, make: impl FnOnce(&mut Written)) -> Result<(), String> {
        let mut next = self.now.clone();
        make(&mut next);
        let bytes = serde_json::to_vec(&next).map_err(|error| error.to_string())?;
        std::fs::create_dir_all(&self.folder)
            .and_then(|()| history::save(&self.folder.join("list.json"), &bytes))
            .map_err(|error| format!("That could not be saved: {error}"))?;
        self.now = next;
        Ok(())
    }
}

/// An extension as the person is shown it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shown {
    id: String,
    store: Store,
    name: String,
    version: String,
    icon: Option<String>,
    reach: Reach,
    on: bool,
    /// It has a page its button opens, and one of settings.
    popup: bool,
    options: bool,
    waiting: bool,
}

fn shown(folder: &Path, kept: &Kept) -> Option<Shown> {
    let about = package::about(folder)?;
    Some(Shown {
        id: kept.id.clone(),
        store: kept.store,
        name: about.name,
        version: about.version,
        icon: about.icon,
        reach: about.reach,
        on: kept.on,
        popup: about.popup.is_some(),
        options: about.options.is_some(),
        waiting: kept.waiting,
    })
}

/// The extensions added here, or none where the engine runs none at all.
pub fn list(app: &AppHandle) -> Option<Vec<Shown>> {
    if !loader::RUNS {
        return None;
    }
    let browser = app.state::<Browser>();
    let held = browser.extensions();
    Some(
        held.now
            .list
            .iter()
            .filter_map(|kept| shown(&held.at(&kept.id, &kept.version), kept))
            .collect(),
    )
}

fn told(app: &AppHandle) {
    let labels: Vec<String> = app.state::<Browser>().hosts().keys().cloned().collect();
    let list = list(app);
    for label in labels {
        super::view::say(app, &label, EVENT, &list);
    }
}

async fn fetched(url: &str) -> Result<Vec<u8>, String> {
    crate::tls::install_provider();
    let said = |error: reqwest::Error| format!("The store could not be reached: {error}");
    let answer = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(15))
        .timeout(std::time::Duration::from_secs(300))
        .build()
        .map_err(said)?
        .get(url)
        .send()
        .await
        .map_err(said)?;
    // 204 is how both stores say they have no such extension for this browser.
    if answer.status() != reqwest::StatusCode::OK {
        return Err("The store has no such extension for this browser.".into());
    }
    answer
        .bytes()
        .await
        .map(|bytes| bytes.to_vec())
        .map_err(said)
}

/// The newest version of `id`, its signature checked, written to a folder of its own name; what it is.
async fn unpacked(app: &AppHandle, store: Store, id: &str) -> Result<package::About, String> {
    let file = fetched(&store.ask(id, "redirect", None)).await?;
    let home = app.state::<Browser>().extensions().folder.join(id);
    let staged = home.join("new");
    let id = id.to_string();
    let work = move || {
        let signed = package::verified(&file, &id)?;
        let _ = std::fs::remove_dir_all(&staged);
        package::unpack(&signed, &staged)?;
        let about = package::about(&staged).ok_or("This extension does not say what it is.")?;
        // Its version is a folder's name: numbers and dots, as a manifest must have it.
        if about.version.is_empty()
            || !about
                .version
                .bytes()
                .all(|one| one.is_ascii_digit() || one == b'.')
        {
            return Err("This extension does not say its version.".to_string());
        }
        let settled = home.join(&about.version);
        // There already, it may be the very one the engine runs.
        if settled.join("manifest.json").is_file() {
            let _ = std::fs::remove_dir_all(&staged);
        } else {
            let _ = std::fs::remove_dir_all(&settled);
            std::fs::rename(&staged, &settled)
                .map_err(|error| format!("The extension could not be written: {error}"))?;
        }
        Ok(about)
    };
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| error.to_string())?
}

/// What the person would be adding: fetched and read, and nothing of it run.
pub async fn offer(app: &AppHandle, store: Store, id: &str) -> Result<Shown, String> {
    if !loader::RUNS || !package::is_id(id) {
        return Err("This browser cannot add that.".into());
    }
    let about = unpacked(app, store, id).await?;
    let kept = Kept {
        id: id.to_string(),
        store,
        version: about.version.clone(),
        on: true,
        reach: about.reach,
        waiting: false,
    };
    let folder = app.state::<Browser>().extensions().at(id, &about.version);
    shown(&folder, &kept).ok_or_else(|| "This extension does not say what it is.".into())
}

/// The person agreed to `version` as they were shown it.
pub async fn add(app: &AppHandle, store: Store, id: &str, version: &str) -> Result<(), String> {
    let browser = app.state::<Browser>();
    let folder = browser.extensions().at(id, version);
    let about = package::about(&folder).filter(|about| about.version == version);
    let about = about.ok_or("That extension is not here any more. Open its page again.")?;
    let page = some_page(app).ok_or("Open a page first.")?;
    loader::add(&page, &folder).await?;
    browser.extensions().change(|now| {
        now.gone.retain(|gone| gone != id);
        let kept = Kept {
            id: id.to_string(),
            store,
            version: version.to_string(),
            on: true,
            reach: about.reach,
            waiting: false,
        };
        match now.list.iter_mut().find(|one| one.id == id) {
            Some(held) => *held = kept,
            None => now.list.push(kept),
        }
    })?;
    told(app);
    Ok(())
}

pub async fn turn(app: &AppHandle, id: &str, on: bool) -> Result<(), String> {
    let kept = app.state::<Browser>().extensions().get(id).cloned();
    if let (Some(page), Some(kept)) = (some_page(app), kept) {
        let loaded = loader::loaded(&page).await?;
        hold(app, &page, &Kept { on, ..kept }, &loaded).await?;
    }
    app.state::<Browser>().extensions().change(|now| {
        if let Some(held) = now.list.iter_mut().find(|one| one.id == id) {
            held.on = on;
        }
    })?;
    told(app);
    Ok(())
}

pub async fn remove(app: &AppHandle, id: &str) -> Result<(), String> {
    let page = some_page(app);
    if let Some(page) = &page {
        loader::turn(page, id, Turn::Away).await?;
    }
    let browser = app.state::<Browser>();
    let folder = {
        let mut held = browser.extensions();
        if held.get(id).is_none() {
            return Ok(());
        }
        held.change(|now| {
            now.list.retain(|one| one.id != id);
            if page.is_none() {
                now.gone.push(id.to_string());
            }
        })?;
        held.folder.join(id)
    };
    let _ = std::fs::remove_dir_all(folder);
    told(app);
    Ok(())
}

/// Has the engine hold `kept` as it is held here: given it again where it is not among the `loaded`, and on or off.
async fn hold(
    app: &AppHandle,
    page: &Webview,
    kept: &Kept,
    loaded: &[loader::Loaded],
) -> Result<(), String> {
    let is = loaded.iter().find(|one| one.id == kept.id);
    if is.is_none() {
        let folder = app
            .state::<Browser>()
            .extensions()
            .at(&kept.id, &kept.version);
        loader::add(page, &folder).await?;
    }
    if is.is_none_or(|one| one.on) != kept.on {
        loader::turn(page, &kept.id, if kept.on { Turn::On } else { Turn::Off }).await?;
    }
    Ok(())
}

/// Has the engine hold `id` before a page of its own is gone to: one it let go of is "blocked by Microsoft Edge".
async fn given(app: &AppHandle, page: &Webview, id: &str) -> Result<(), String> {
    let kept = app.state::<Browser>().extensions().get(id).cloned();
    let kept = kept.ok_or("That extension is not here any more.")?;
    let loaded = loader::loaded(page).await?;
    hold(app, page, &kept, &loaded).await
}

/// The address of the page `id`'s button opens, or of its settings.
fn page_of(app: &AppHandle, id: &str, settings: bool) -> Option<Url> {
    let browser = app.state::<Browser>();
    let held = browser.extensions();
    let kept = held.get(id).filter(|kept| kept.on)?;
    let about = package::about(&held.at(id, &kept.version))?;
    let page = if settings { about.options } else { about.popup }?;
    let address = format!(
        "{}://{id}/{}",
        address::EXTENSION,
        page.trim_start_matches('/')
    );
    address::page(&address)
}

/// Opens `id`'s settings in a tab of `host`'s, or the page its button opens in a panel under that button, `at` this place.
pub async fn open(
    app: &AppHandle,
    host: &View,
    id: &str,
    settings: bool,
    at: Option<Place>,
) -> Result<(), String> {
    let url = page_of(app, id, settings).ok_or("That extension has no such page.")?;
    #[cfg(windows)]
    if let (false, Some(at)) = (settings, at) {
        let View::Webview(host) = host;
        return popup::open(app, host, id, url, at).await;
    }
    #[cfg(not(windows))]
    let _ = at;
    if let Some(page) = some_page(app) {
        given(app, &page, id).await?;
    }
    let url = Some(url.to_string());
    act_on(
        app,
        host.label(),
        Act::Open {
            url,
            beside: None,
            account: Some(accounts::USUAL),
        },
    );
    Ok(())
}

/// A page on the browser's own profile, which is all the engine takes a word about extensions through.
pub(super) fn some_page(app: &AppHandle) -> Option<Webview> {
    let browser = app.state::<Browser>();
    let hosts = browser.hosts();
    hosts
        .values()
        .filter(|host| host.private.is_none())
        .flat_map(|host| host.tabs.list())
        .find_map(|tab| app.get_webview(&pages::label(tab.id)))
}

/// The first page of a run is up: what is here is what the engine has, and newer versions are looked for.
pub fn page_up(app: &AppHandle) {
    if !loader::RUNS
        || app
            .state::<Browser>()
            .extensions()
            .settled
            .swap(true, Ordering::SeqCst)
    {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(error) = settle(&app).await {
            eprintln!("intentic: the browser's extensions could not be put in place: {error}");
        }
        renew(&app).await;
    });
}

async fn settle(app: &AppHandle) -> Result<(), String> {
    let browser = app.state::<Browser>();
    let (list, gone) = {
        let held = browser.extensions();
        (held.now.list.clone(), held.now.gone.clone())
    };
    if list.is_empty() && gone.is_empty() {
        return Ok(());
    }
    let page = some_page(app).ok_or("no page is open")?;
    let loaded = loader::loaded(&page).await?;
    for id in &gone {
        loader::turn(&page, id, Turn::Away).await?;
    }
    for kept in &list {
        hold(app, &page, kept, &loaded).await?;
        // The versions before it, which nothing runs from now.
        let home = browser.extensions().folder.join(&kept.id);
        for old in std::fs::read_dir(home).into_iter().flatten().flatten() {
            if old.file_name() != kept.version.as_str() {
                let _ = std::fs::remove_dir_all(old.path());
            }
        }
    }
    if !gone.is_empty() {
        browser.extensions().change(|now| now.gone.clear())?;
    }
    Ok(())
}

/// Once a day: the newer version of each, in the older one's place, or marked as waiting where it reaches further.
async fn renew(app: &AppHandle) {
    let browser = app.state::<Browser>();
    let (list, looked) = {
        let held = browser.extensions();
        (held.now.list.clone(), held.now.looked)
    };
    if list.is_empty() || now().saturating_sub(looked) < LOOK_EVERY_MS {
        return;
    }
    for kept in &list {
        if let Err(error) = renew_one(app, kept).await {
            eprintln!(
                "intentic: {} could not be looked for a newer version of: {error}",
                kept.id
            );
        }
    }
    let _ = browser.extensions().change(|held| held.looked = now());
    told(app);
}

async fn renew_one(app: &AppHandle, kept: &Kept) -> Result<(), String> {
    let answer = fetched(&kept.store.ask(&kept.id, "updatecheck", Some(&kept.version))).await?;
    let newest = version_in(&String::from_utf8_lossy(&answer));
    if !newest.is_some_and(|newest| newer(&newest, &kept.version)) {
        return Ok(());
    }
    let about = unpacked(app, kept.store, &kept.id).await?;
    let browser = app.state::<Browser>();
    let further = about.reach.beyond(&kept.reach);
    if !further {
        let folder = browser.extensions().at(&kept.id, &about.version);
        let page = some_page(app).ok_or("no page is open")?;
        loader::add(&page, &folder).await?;
        if !kept.on {
            loader::turn(&page, &kept.id, Turn::Off).await?;
        }
    }
    let changed = browser.extensions().change(|now| {
        if let Some(held) = now.list.iter_mut().find(|one| one.id == kept.id) {
            if further {
                held.waiting = true;
            } else {
                (held.version, held.waiting) = (about.version, false);
            }
        }
    });
    changed
}

/// The version a store's answer names. Pure.
fn version_in(answer: &str) -> Option<String> {
    let check = &answer[answer.find("<updatecheck")?..];
    let check = &check[..check.find('>')?];
    let from = check.find(" version=\"")? + " version=\"".len();
    let version = &check[from..];
    Some(version[..version.find('"')?].to_string())
}

/// Whether version `one` is after `other`, number by number. Pure.
fn newer(one: &str, other: &str) -> bool {
    let numbers = |version: &str| -> Vec<u64> {
        let mut numbers: Vec<u64> = version
            .split('.')
            .map(|part| part.parse().unwrap_or(0))
            .collect();
        numbers.resize(4.max(numbers.len()), 0);
        numbers
    };
    numbers(one) > numbers(other)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_version_is_newer_by_its_numbers_and_not_by_its_letters() {
        assert!(newer("1.10", "1.9.3"));
        assert!(newer("2026.1218.1630", "2026.1217.9"));
        assert!(!newer("1.2", "1.2.0"));
        assert!(!newer("1.2", "1.3"));
    }

    #[test]
    fn a_stores_answer_names_the_version_it_has() {
        let chrome = r#"<?xml version="1.0"?><gupdate protocol="2.0"><app appid="a" status="ok"><updatecheck codebase="https://a.test/x.crx" size="9" status="ok" version="2.4.1"/></app></gupdate>"#;
        assert_eq!(version_in(chrome).as_deref(), Some("2.4.1"));
        assert_eq!(
            version_in(
                r#"<gupdate><app status="ok"><updatecheck status="noupdate"/></app></gupdate>"#
            ),
            None
        );
    }

    #[test]
    fn a_store_is_asked_for_one_extension_at_the_version_held() {
        let asked = Store::Chrome.ask("abc", "updatecheck", Some("1.2"));
        assert!(
            asked.contains("response=updatecheck") && asked.ends_with("x=id%3Dabc%26v%3D1.2%26uc")
        );
        assert!(Store::Edge
            .ask("abc", "redirect", None)
            .contains("x=id%3Dabc%26installsource"));
    }

    #[test]
    fn what_was_added_is_there_after_a_restart() {
        let folder = std::env::temp_dir().join(format!("intentic-exts-{}", std::process::id()));
        let mut held = Extensions::load(folder.clone());
        held.change(|now| {
            now.list.push(Kept {
                id: "a".repeat(32),
                store: Store::Edge,
                version: "1.0".into(),
                on: false,
                reach: Reach::default(),
                waiting: false,
            });
        })
        .unwrap();
        let again = Extensions::load(folder.clone());
        assert_eq!(again.now, held.now);
        assert!(again.get(&"a".repeat(32)).is_some_and(|kept| !kept.on));
        std::fs::remove_dir_all(&folder).unwrap();
    }
}
