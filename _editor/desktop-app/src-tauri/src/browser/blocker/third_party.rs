//! OTHER SITES' COOKIES (2026-12-25), kept out of every page by WebView2 itself: whoever asks for them, a frame, a worker or
//! a page fetched ahead, and the few it keeps apart for each site are left. It has no call for that and does it on an
//! extension's word, so there is one here, of the app's own and in no list a person is shown. It is told which sites are
//! let through by a file beside it, and is loaded anew where they change, which holds at once and past a restart.
//!
//! A private window needs none: the engine keeps them out of those by itself, but where a site is let through in the others.

use super::super::extensions::{loader, some_page};
use super::super::view::View;
use super::super::{cookies, Browser};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Manager, Url, Webview};

const MANIFEST: &str = include_str!("third_party/manifest.json");
const WORKER: &str = include_str!("third_party/background.js");

/// The name the engine gives it, made of the key in its manifest, which is there for nothing else: the same in every folder.
const ID: &str = "abpkooahjjihkeljefllnffafhbchppg";

/// Where it writes that it is done, as a cookie of a site nobody can have (RFC 2606).
const TOLD: &str = "https://intentic.invalid/";
const TOLD_WITHIN: Duration = Duration::from_secs(2);

/// How long a page waits for the engine to be told, which takes a third of a second.
const WAITS: Duration = Duration::from_secs(3);

/// The engine was told in this run what was chosen. What it remembers of the last one is not to be relied on: an app cut
/// short leaves it with what it had some seconds before.
static SETTLED: AtomicBool = AtomicBool::new(false);
/// A page waited for that once in this run: where it cannot be had, the others do not.
static WAITED: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Serialize, Deserialize)]
struct Given {
    sites: Vec<String>,
    /// What it writes once it is done with these.
    word: String,
}

/// A page is up that the engine can be spoken to through, which it is, once in a run. What the page is to wait for before
/// it sets out: nothing, where the engine was told the same before.
pub fn told(app: &AppHandle) -> Option<impl std::future::Future<Output = ()>> {
    if SETTLED.load(Ordering::SeqCst) {
        return None;
    }
    let (sites, folder) = chosen(app);
    let is_new = sites.is_some_and(|sites| !is_written(&folder, &sites));
    let app = app.clone();
    let settling = tauri::async_runtime::spawn(async move { settle(&app).await });
    (is_new && !WAITED.load(Ordering::SeqCst)).then_some(async {
        let _ = tokio::time::timeout(WAITS, settling).await;
        WAITED.store(true, Ordering::SeqCst);
    })
}

/// The sites let through, none where nothing is kept out, and where the extension is written.
fn chosen(app: &AppHandle) -> (Option<Vec<String>>, PathBuf) {
    let browser = app.state::<Browser>();
    let blocker = browser.blocker();
    let folder = blocker.file.with_extension("").join("third-party");
    (blocker.open_to_others(false), folder)
}

/// Has the engine keep out what was chosen, and answers once it does.
pub async fn settle(app: &AppHandle) {
    static ONE_AT_A_TIME: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _held = ONE_AT_A_TIME.lock().await;
    let was_told = SETTLED.swap(false, Ordering::SeqCst);
    // With none open but a private one, the next page sees to it.
    let Some(page) = some_page(app) else {
        return;
    };
    match put(app, &page, was_told).await {
        Ok(()) => SETTLED.store(true, Ordering::SeqCst),
        Err(error) => eprintln!("browser: other sites' cookies are not kept out: {error}"),
    }
}

async fn put(app: &AppHandle, page: &Webview, was_told: bool) -> Result<(), String> {
    let (sites, folder) = chosen(app);
    let held = loader::loaded(page).await?;
    let held = held.into_iter().find(|one| one.id == ID);
    let Some(sites) = sites else {
        return match held {
            Some(_) => loader::turn(page, ID, loader::Turn::Away).await,
            None => Ok(()),
        };
    };
    if was_told && is_written(&folder, &sites) && held.is_some_and(|held| held.on) {
        return Ok(());
    }
    let word = uuid::Uuid::new_v4().simple().to_string();
    write(&folder, sites, &word)
        .map_err(|error| format!("they could not be written down: {error}"))?;
    loader::add(page, &folder).await?;
    loader::turn(page, ID, loader::Turn::On).await?;
    done(page, &word).await
}

const FILES: [(&str, &str); 2] = [("manifest.json", MANIFEST), ("background.js", WORKER)];
const GIVEN: &str = "given.json";

/// Whether the extension there is this one, letting others into `sites` alone.
fn is_written(folder: &Path, sites: &[String]) -> bool {
    let given = std::fs::read(folder.join(GIVEN)).ok();
    given
        .and_then(|bytes| serde_json::from_slice::<Given>(&bytes).ok())
        .is_some_and(|given| given.sites == sites)
        && FILES.iter().all(|(name, text)| {
            std::fs::read_to_string(folder.join(name)).is_ok_and(|there| there == *text)
        })
}

fn write(folder: &Path, sites: Vec<String>, word: &str) -> std::io::Result<()> {
    std::fs::create_dir_all(folder)?;
    for (name, text) in FILES {
        std::fs::write(folder.join(name), text)?;
    }
    let word = word.to_string();
    std::fs::write(
        folder.join(GIVEN),
        serde_json::to_vec(&Given { sites, word })?,
    )
}

/// Waits until the extension wrote `word`: a page loaded before that would still be judged as before.
async fn done(page: &Webview, word: &str) -> Result<(), String> {
    let place = Url::parse(TOLD).map_err(|error| error.to_string())?;
    let page = View::from(page.clone());
    let until = tokio::time::Instant::now() + TOLD_WITHIN;
    // allow(product-polling): WebView2 has no event for a cookie or for what an extension set; ten looks a second for two seconds at most, only once it was told something
    while tokio::time::Instant::now() < until {
        tokio::time::sleep(Duration::from_millis(100)).await;
        let there = cookies::of(&page, &place).await?;
        if there.iter().any(|cookie| cookie.value == word) {
            return Ok(());
        }
    }
    Err("the engine did not say it has them.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_is_written_anew_only_where_something_changed() {
        let folder = std::env::temp_dir().join(format!("intentic-3p-{}", uuid::Uuid::new_v4()));
        let one = vec!["a.test".to_string()];
        assert!(!is_written(&folder, &[]));
        write(&folder, one.clone(), "one").unwrap();
        assert!(is_written(&folder, &one));
        assert!(!is_written(&folder, &[]));
        std::fs::write(folder.join("background.js"), "an older one").unwrap();
        assert!(!is_written(&folder, &one));
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn its_name_is_what_the_engine_makes_of_its_key() {
        use base64::Engine;
        use sha2::Digest;
        let manifest: serde_json::Value = serde_json::from_str(MANIFEST).unwrap();
        let key = base64::engine::general_purpose::STANDARD
            .decode(manifest["key"].as_str().unwrap())
            .unwrap();
        let name: String = sha2::Sha256::digest(key)[..16]
            .iter()
            .flat_map(|byte| [byte >> 4, byte & 15])
            .map(|half| char::from(b'a' + half))
            .collect();
        assert_eq!(name, ID);
    }
}
