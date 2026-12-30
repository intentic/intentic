//! A PAGE READ AS A DOCUMENT (2026-12-25): its headings, words, lists and pictures and nothing else of it, drawn by the app
//! itself (web, local/browser/reading/). None of the site's code is in it, and none runs behind it: the page is let go
//! of as a tab nobody looks at lets go of its own (rest.rs), and comes back as it was once it is wanted again. One that
//! something else needs stays behind the document and runs on: a private window's, which holds that window's session, one an
//! agent is at work on, and one with something unsaved in it.
//!
//! - WHAT IS READ is what the page showed as it was turned to a document, so one behind a sign-in can be read too. A link
//!   followed from there is asked of its site as anybody could ask for it, with no cookie (looks/fetched.rs), as Markdown
//!   where the site has it and as HTML where not. What comes is only text here: the app's page makes a document of it, and
//!   draws nothing it does not know.
//! - WHERE THERE IS NOTHING TO READ, by the site's answer or by what the app's page made of it, the tab is on the page itself.
//! - A DOCUMENT IS A STOP of its tab like any page: Back comes to it as a document, read as far as it was. The one a tab is
//!   on is kept on this computer until the tab leaves it, so it is there after a restart and with no network. A private
//!   window's is not.

use super::looks::fetched::{fetched, What};
use super::stands::same;
use super::view::{self, View};
use super::{address, changed, focus_page, pages, rest, save_later, save_soon, tell, Browser};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Manager};

/// How many of a tab's documents it is known of that they were read, and of how many the text is held.
const READ: usize = 12;
const HELD: usize = 4;
const ANSWERS_WITHIN: Duration = Duration::from_secs(5);
const LIMIT: usize = 4 << 20;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Html,
    Markdown,
}

/// What a document is made of, as it was had.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Source {
    /// Where it was found, which what it links to is meant from.
    pub url: String,
    pub kind: Kind,
    pub text: String,
}

/// A tab is read as a document.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Reading {
    /// How far, in blocks of it.
    pub at: f64,
    /// What it is made of has come.
    pub here: bool,
}

#[derive(Debug, Clone)]
struct Read {
    url: String,
    at: f64,
    source: Option<Arc<Source>>,
}

/// The documents of each tab, the one come to last at the end.
#[derive(Debug, Default)]
pub struct Readings {
    folder: PathBuf,
    tabs: HashMap<u32, Vec<Read>>,
    on_their_way: HashSet<u32>,
}

impl Readings {
    pub fn load(folder: PathBuf) -> Self {
        Readings {
            folder,
            ..Readings::default()
        }
    }

    fn find(&self, id: u32, url: &str) -> Option<&Read> {
        self.tabs.get(&id)?.iter().find(|read| same(&read.url, url))
    }

    fn find_mut(&mut self, id: u32, url: &str) -> Option<&mut Read> {
        let mut reads = self.tabs.get_mut(&id)?.iter_mut();
        reads.find(|read| same(&read.url, url))
    }

    /// How `url` is read in tab `id`, where it is read there.
    pub fn of(&self, id: u32, url: &str) -> Option<Reading> {
        self.find(id, url).map(|read| Reading {
            at: read.at,
            here: read.source.is_some(),
        })
    }

    pub fn source(&self, id: u32, url: &str) -> Option<Arc<Source>> {
        self.find(id, url)?.source.clone()
    }

    /// Tab `id` reads `url`, from `at` on.
    pub fn begins(&mut self, id: u32, url: &str, at: f64, source: Option<Source>) -> Reading {
        let reads = self.tabs.entry(id).or_default();
        reads.retain(|read| !same(&read.url, url));
        reads.push(Read {
            url: url.to_string(),
            at,
            source: source.map(Arc::new),
        });
        let over = reads.len().saturating_sub(READ);
        reads.drain(..over);
        let old = reads.len().saturating_sub(HELD);
        for read in &mut reads[..old] {
            read.source = None;
        }
        Reading {
            at,
            here: self.source(id, url).is_some(),
        }
    }

    fn had(&mut self, id: u32, url: &str, source: Source) {
        if let Some(read) = self.find_mut(id, url) {
            read.source = Some(Arc::new(source));
        }
    }

    /// Tab `id` is to read `url` as it is by now.
    pub fn again(&mut self, id: u32, url: &str) -> Reading {
        let _ = std::fs::remove_file(self.file(url));
        let at = self.find(id, url).map_or(0.0, |read| read.at);
        self.begins(id, url, at, None)
    }

    /// Tab `id` is on the page at `url` itself again.
    pub fn ends(&mut self, id: u32, url: &str) {
        if let Some(reads) = self.tabs.get_mut(&id) {
            reads.retain(|read| !same(&read.url, url));
        }
    }

    pub fn goes_on_as(&mut self, was: u32, now: u32) {
        if let Some(reads) = self.tabs.remove(&was) {
            self.tabs.insert(now, reads);
        }
    }

    pub fn keep(&mut self, are: impl Fn(u32) -> bool) {
        self.tabs.retain(|id, _| are(*id));
    }

    /* ON THIS COMPUTER'S DISK. */

    fn file(&self, url: &str) -> PathBuf {
        let page = url.split('#').next().unwrap_or_default();
        let name: String = Sha256::digest(page.as_bytes())
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        self.folder.join(format!("{name}.json"))
    }

    /// Every document kept there that is of none of `urls` goes.
    pub fn sweep(&self, urls: &HashSet<String>) {
        let wanted: HashSet<PathBuf> = urls.iter().map(|url| self.file(url)).collect();
        let Ok(files) = std::fs::read_dir(&self.folder) else {
            return;
        };
        for file in files.flatten().map(|file| file.path()) {
            // One being written is another name's yet, and one that was of no use (history.rs `read_or`) may be all there is of it.
            if !wanted.contains(&file) && file.extension().is_some_and(|kind| kind == "json") {
                let _ = std::fs::remove_file(file);
            }
        }
    }
}

fn keep_on_disk(app: &AppHandle, url: &str, source: &Source) {
    let (folder, file) = {
        let browser = app.state::<Browser>();
        let readings = browser.readings();
        (readings.folder.clone(), readings.file(url))
    };
    let kept = std::fs::create_dir_all(folder)
        .and_then(|()| serde_json::to_vec(source).map_err(std::io::Error::other))
        .and_then(|bytes| super::history::save(&file, &bytes));
    if let Err(error) = kept {
        eprintln!("intentic: a document was not kept: {error}");
    }
}

fn on_disk(app: &AppHandle, url: &str) -> Option<Source> {
    let file = app.state::<Browser>().readings().file(url);
    super::history::read(&file)
}

/* A PAGE TURNED TO A DOCUMENT, AND BACK. */

/// What of the page is to be read, as its own document has it now: what it shows, pictures as it had them, and no code.
const TAKEN: &str = r#"
const root = document.documentElement;
const copy = root.cloneNode(true);
const live = root.getElementsByTagName("*");
const made = [...copy.getElementsByTagName("*")];
const gone = [];
for (let at = 0; at < made.length; at += 1) {
    const [one, other] = [live[at], made[at]];
    if (one instanceof HTMLImageElement && one.currentSrc !== "") {
        other.setAttribute("src", one.currentSrc);
        other.removeAttribute("srcset");
    }
    if (document.body?.contains(one) && one.closest("details") === null && one.checkVisibility?.() === false) {
        gone.push(other);
    }
}
gone.push(...copy.querySelectorAll("script:not([type='application/ld+json']), style, link, template, noscript, svg, canvas, form input, button, select"));
for (const one of gone) one.remove();
return JSON.stringify({ kind: document.contentType, url: location.href, text: copy.outerHTML });
"#;

#[derive(Deserialize)]
struct Taken {
    kind: String,
    url: String,
    text: String,
}

/// What a page said there is of it to read. Pure.
fn read_of(said: &str, url: &str) -> Option<Source> {
    let taken: Taken = serde_json::from_str(said).ok()?;
    let is_written = matches!(taken.kind.as_str(), "text/html" | "application/xhtml+xml");
    (is_written && same(&taken.url, url) && taken.text.len() <= LIMIT).then_some(Source {
        url: taken.url,
        kind: Kind::Html,
        text: taken.text,
    })
}

async fn taken(page: &View, url: &str) -> Option<Source> {
    let (say, heard) = tokio::sync::oneshot::channel();
    pages::run(page, TAKEN.to_string(), say);
    let said = tokio::time::timeout(ANSWERS_WITHIN, heard).await;
    read_of(&said.ok()?.ok()?.ok()?, url)
}

/// Tab `id` is read as a document, or is on its page again: the other of what it is, with nothing said.
pub(super) fn turn(app: &AppHandle, id: u32, on: Option<bool>) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let browser = app.state::<Browser>();
        let is_read = browser.with_host_of(id, |_, host| {
            host.tabs.get(id).is_some_and(|tab| tab.reading.is_some())
        });
        let Some(is_read) = is_read else {
            return;
        };
        if on.unwrap_or(!is_read) == is_read {
            return;
        }
        if is_read {
            leaves(&app, id);
        } else {
            reads(&app, id).await;
        }
    });
}

async fn reads(app: &AppHandle, id: u32) -> Option<()> {
    let browser = app.state::<Browser>();
    let page = view::of(app, &pages::label(id))?;
    let (url, private) = browser.with_host_of(id, |_, host| {
        let tab = host.tabs.get(id)?;
        Some((tab.url.clone(), host.private.is_some()))
    })??;
    address::web(&url)?;
    let source = taken(&page, &url).await?;
    let label = browser.with_host_of(id, |label, host| {
        let is_front = host.tab() == Some(id);
        let tab = host.tabs.get_mut(id).filter(|tab| same(&tab.url, &url))?;
        tab.reading = Some(browser.readings().begins(id, &url, 0.0, Some(source)));
        tab.find = None;
        Some((label.to_string(), is_front))
    });
    let (label, is_front) = label??;
    changed(app, &label);
    let kept = browser.readings().source(id, &url).filter(|_| !private);
    if let Some(kept) = kept {
        // Only now, when the tab is one that reads it: what no tab does is swept away.
        keep_on_disk(app, &url, &kept);
    }
    if is_front {
        // The keyboard was in the page, which is out of sight now.
        if let Some(host) = view::of(app, &label) {
            host.set_focus();
        }
    }
    // One that has something to lose stays, out of sight.
    rest::let_rest(app, id).await;
    save_soon(app);
    Some(())
}

fn leaves(app: &AppHandle, id: u32) {
    let browser = app.state::<Browser>();
    let left = browser.with_host_of(id, |label, host| {
        let is_front = host.tab() == Some(id);
        let tab = host.tabs.get_mut(id)?;
        tab.reading.take()?;
        tab.find = None;
        tab.loading |= tab.asleep && is_front;
        browser.readings().ends(id, &tab.url);
        Some((label.to_string(), is_front))
    });
    if let Some((label, is_front)) = left.flatten() {
        changed(app, &label);
        if is_front {
            focus_page(app, &label);
        }
        save_soon(app);
    }
}

/// A link of the document tab `id` is on: another document, in its place. Where the page before it is still there, which it
/// is for a reason, the link is that page's to follow.
pub(super) fn follow(app: &AppHandle, id: u32, url: &str) {
    let Some(to) = address::web(url) else {
        // One to write to, or to ring.
        let mail = tauri::Url::parse(url).ok();
        if mail.is_some_and(|mail| matches!(address::goes(&mail), address::Goes::System)) {
            use tauri_plugin_opener::OpenerExt;
            let _ = app.opener().open_url(url, None::<&str>);
        }
        return;
    };
    let browser = app.state::<Browser>();
    let page = view::of(app, &pages::label(id));
    let is_followed = browser.with_host_of(id, |label, host| {
        let tab = host.tabs.get_mut(id).filter(|tab| tab.reading.is_some())?;
        tab.find = None;
        if page.is_some() {
            tab.reading = None;
            return Some((label.to_string(), true));
        }
        let mut stands = browser.stands();
        (tab.back, tab.forward) = stands.went(id, to.as_str());
        if address::origin(&tab.url) != address::origin(to.as_str()) {
            tab.favicon = None;
        }
        (tab.url, tab.title) = (to.to_string(), None);
        tab.reading = Some(browser.readings().begins(id, to.as_str(), 0.0, None));
        (tab.readable, tab.blocked, tab.look) = (true, 0, None);
        Some((label.to_string(), false))
    });
    let Some((label, is_the_pages)) = is_followed.flatten() else {
        return;
    };
    if let (Some(page), true) = (page, is_the_pages) {
        let _ = app.run_on_main_thread(move || {
            page.navigate(to);
        });
    }
    changed(app, &label);
}

/// Tab `id` is looked at and what it reads is not here: from this computer, where it was kept, or from its site.
pub(super) fn wants(app: &AppHandle, id: u32) {
    let browser = app.state::<Browser>();
    if !browser.readings().on_their_way.insert(id) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let label = come(&app, id).await;
        app.state::<Browser>().readings().on_their_way.remove(&id);
        if let Some(label) = label {
            changed(&app, &label);
        }
    });
}

async fn come(app: &AppHandle, id: u32) -> Option<String> {
    let browser = app.state::<Browser>();
    let (label, url, private) = browser.with_host_of(id, |label, host| {
        let tab = host.tabs.get_mut(id)?;
        tab.loading = true;
        Some((label.to_string(), tab.url.clone(), host.private.is_some()))
    })??;
    tell(app, &label);
    let kept = (!private).then(|| on_disk(app, &url)).flatten();
    let is_new = kept.is_none();
    let source = match kept {
        Some(kept) => Some(kept),
        None => asked(&url, private).await,
    };
    if let (Some(source), true, false) = (&source, is_new, private) {
        keep_on_disk(app, &url, source);
        browser.history().visited(&url, false, super::now());
    }
    let there = browser.with_host_of(id, |label, host| {
        let tab = host.tabs.get_mut(id)?;
        // Where it went on meanwhile, that is asked for next.
        if tab.reading.is_some() && same(&tab.url, &url) {
            let mut readings = browser.readings();
            match source {
                Some(source) => {
                    readings.had(id, &url, source);
                    tab.loading = false;
                }
                None => readings.ends(id, &url),
            }
            tab.reading = readings.of(id, &url);
        }
        Some(label.to_string())
    });
    if is_new {
        save_soon(app);
    }
    there?
}

/// `url` as its site gives it to anybody.
async fn asked(url: &str, private: bool) -> Option<Source> {
    let found = fetched(What::Page, url, url, private).await?;
    let kind = if found.kind.starts_with("text/markdown") {
        Kind::Markdown
    } else {
        Kind::Html
    };
    Some(Source {
        url: found.url.to_string(),
        kind,
        text: found.body.clone(),
    })
}

/// What tab `id`, which is window `label`'s, reads now.
pub(super) fn shown(app: &AppHandle, label: &str, id: u32) -> Option<Source> {
    let browser = app.state::<Browser>();
    let (url, _) = read_in(&browser, label, id)?;
    let source = browser.readings().source(id, &url)?;
    Some(Source::clone(&source))
}

pub(super) async fn picture(app: &AppHandle, label: &str, id: u32, url: &str) -> Option<String> {
    let (page, private) = read_in(&app.state::<Browser>(), label, id)?;
    let found = fetched(What::Picture, url, &page, private).await?;
    let kind = found.kind.split(';').next().unwrap_or_default().trim();
    Some(format!("data:{kind};base64,{}", found.body))
}

/// The address tab `id` of window `label` reads as a document, and whether that is a private window.
fn read_in(browser: &Browser, label: &str, id: u32) -> Option<(String, bool)> {
    let hosts = browser.hosts();
    let host = hosts.get(label)?;
    let mut here = host.tabs.list().iter();
    let tab = here.find(|tab| tab.id == id && tab.reading.is_some())?;
    Some((tab.url.clone(), host.private.is_some()))
}

/// How the document tab `id` is on stands: read to `at`, and called `title` where it says so.
pub(super) fn stands(app: &AppHandle, id: u32, url: &str, at: f64, title: Option<&str>) {
    let browser = app.state::<Browser>();
    let named = browser.with_host_of(id, |label, host| {
        let private = host.private.is_some();
        let tab = host.tabs.get_mut(id).filter(|tab| same(&tab.url, url))?;
        let reading = tab.reading.as_mut()?;
        reading.at = at;
        if let Some(read) = browser.readings().find_mut(id, url) {
            read.at = at;
        }
        // One that came from its page has that page's.
        let title = title.filter(|title| !title.is_empty() && tab.title.is_none())?;
        tab.title = Some(title.to_string());
        Some((label.to_string(), private))
    });
    if let Some((label, private)) = named.flatten() {
        if !private {
            browser.history().titled(url, title.unwrap_or_default());
        }
        tell(app, &label);
    }
    save_later(app);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn source(url: &str) -> Source {
        Source {
            url: url.into(),
            kind: Kind::Html,
            text: format!("<p>{url}</p>"),
        }
    }

    #[test]
    fn a_document_gone_back_to_is_read_from_where_it_was_left() {
        let mut readings = Readings::default();
        let at = |at: f64, here: bool| Some(Reading { at, here });
        assert_eq!(readings.of(1, "https://a.test/"), None);
        readings.begins(1, "https://a.test/", 0.0, Some(source("https://a.test/")));
        readings.find_mut(1, "https://a.test/#part").unwrap().at = 7.5;
        readings.begins(1, "https://b.test/", 0.0, None);
        assert_eq!(readings.of(1, "https://b.test/"), at(0.0, false));
        assert_eq!(readings.of(1, "https://a.test/"), at(7.5, true));
        readings.had(1, "https://b.test/", source("https://b.test/"));
        assert_eq!(readings.of(1, "https://b.test/"), at(0.0, true));
        assert_eq!(readings.of(2, "https://b.test/"), None, "another tab's");
        readings.goes_on_as(1, 2);
        readings.ends(2, "https://a.test/");
        assert_eq!(readings.of(2, "https://a.test/"), None, "the page itself");
        assert_eq!(readings.of(2, "https://b.test/"), at(0.0, true));
        readings.keep(|id| id != 2);
        assert_eq!(readings.of(2, "https://b.test/"), None);
    }

    #[test]
    fn the_text_of_the_last_few_is_held_and_of_the_others_only_how_far_they_were_read() {
        let mut readings = Readings::default();
        for page in 0..20 {
            let url = format!("https://{page}.test/");
            readings.begins(1, &url, f64::from(page), Some(source(&url)));
        }
        let of = |page: u32| readings.of(1, &format!("https://{page}.test/"));
        assert_eq!(of(7), None);
        assert_eq!(
            of(8).map(|reading| (reading.at, reading.here)),
            Some((8.0, false))
        );
        assert_eq!(of(16).map(|reading| reading.here), Some(true));
    }

    #[test]
    fn what_a_page_says_of_itself_is_read_where_it_was_written() {
        let said = |kind: &str, url: &str| {
            read_of(
                &serde_json::json!({ "kind": kind, "url": url, "text": "<html></html>" })
                    .to_string(),
                "https://a.test/one",
            )
        };
        assert!(said("text/html", "https://a.test/one#two").is_some());
        assert!(said("application/pdf", "https://a.test/one").is_none());
        // It went on to another as it was asked.
        assert!(said("text/html", "https://a.test/two").is_none());
        assert!(read_of("null", "https://a.test/one").is_none());
    }

    #[test]
    fn only_the_documents_tabs_are_on_stay_on_the_disk() {
        let folder = std::env::temp_dir().join(format!("intentic-reading-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let readings = Readings::load(folder.clone());
        let lost = readings
            .file("https://a.test/")
            .with_extension("json.unreadable-5");
        std::fs::write(&lost, "{").unwrap();
        for url in ["https://a.test/", "https://b.test/"] {
            let bytes = serde_json::to_vec(&source(url)).unwrap();
            super::super::history::save(&readings.file(url), &bytes).unwrap();
        }
        readings.sweep(&HashSet::from(["https://b.test/#part".to_string()]));
        assert!(!readings.file("https://a.test/").exists());
        assert!(lost.exists());
        let kept = std::fs::read(readings.file("https://b.test/")).unwrap();
        assert_eq!(
            serde_json::from_slice::<Source>(&kept).unwrap(),
            source("https://b.test/")
        );
        std::fs::remove_dir_all(folder).unwrap();
    }
}
