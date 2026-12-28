//! A FILE OF THIS COMPUTER IN A TAB (2026-12-25), or a folder, or what an archive holds: dropped on the browser (drops.rs), or
//! its address typed.
//!
//! No engine shows most of what a person has, so what is drawn is the app's own page on it, with the viewers a document's
//! window has (local.rs), in a webview of its own: never the tab's of a site, which no capability and no file may reach. It
//! is read-only and told of nothing but what the tab was lent (local/lent.rs), for as long as the tab is there. No
//! capability names its label either: the page asks the app for nothing.
//!
//! No page and no agent opens one or is told there is one: `address::web` is all either gets a tab to.

use super::drops::{self, Onto};
use super::stage::Place;
use super::tabs::Tab;
use super::view::View;
use super::{address, changed, hear, menu, opened_by_page, pages, Browser, Word};
use crate::local::lent;
use serde::Serialize;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{MutexGuard, PoisonError};
use tauri::webview::{NewWindowResponse, PageLoadEvent};
use tauri::{AppHandle, LogicalPosition, Manager, Url};

pub use crate::labels::{document as label, is_document as is};

/// Why what a tab is on is not shown.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Trouble {
    Gone,
    Denied,
    /// An archive with a password.
    Locked,
    TooLarge,
    Failed,
}

impl From<&crate::local::Trouble> for Trouble {
    fn from(why: &crate::local::Trouble) -> Self {
        use crate::local::Trouble as Why;
        match why {
            Why::Gone(_) => Trouble::Gone,
            Why::NotAllowed(_) => Trouble::Denied,
            Why::Locked(_) => Trouble::Locked,
            Why::TooLarge(_) => Trouble::TooLarge,
            Why::Missing(_) | Why::NotStarted(_) | Why::Refused(_) | Why::Failed(_) => {
                Trouble::Failed
            }
        }
    }
}

/// A tab on `path`, read when it is looked at if `asleep`.
pub(super) fn tab(id: u32, path: &Path, asleep: bool) -> Option<Tab> {
    // A folder's address ends as one, which is how its tab is told from a file's.
    let url = match path.is_dir() {
        true => Url::from_directory_path(path),
        false => Url::from_file_path(path),
    }
    .ok()?;
    Some(Tab {
        loading: !asleep,
        asleep,
        ..Tab::new(id, url.as_str())
    })
}

/// The page of tab `id` on `path`, made in `host`'s window; none yet while what it shows is on its way, whose coming draws
/// the window again. On the main thread.
pub(super) fn page(
    app: &AppHandle,
    host: &View,
    id: u32,
    path: PathBuf,
    private: bool,
    place: Option<Place>,
) -> Option<View> {
    match lent::of(app, id) {
        Some(lent) => build(app, host, id, &lent.init, private, place)
            .map_err(|error| eprintln!("intentic: a file's page could not be opened: {error}"))
            .ok(),
        None => {
            fetch(app, id, path);
            None
        }
    }
}

fn on_their_way(browser: &Browser) -> MutexGuard<'_, HashSet<u32>> {
    browser
        .fetching
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
}

fn fetch(app: &AppHandle, id: u32, path: PathBuf) {
    if !on_their_way(&app.state::<Browser>()).insert(id) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        hear(&app, id, Word::Loading(true));
        #[cfg(target_os = "linux")]
        let is_let = super::engine::container::lets(&app, &path);
        #[cfg(not(target_os = "linux"))]
        let is_let = true;
        let trouble = if is_let {
            lent::lend(&app, id, &path).err()
        } else {
            let why = "the person did not let the browser have it".to_string();
            Some(crate::local::Trouble::NotAllowed(why))
        };
        on_their_way(&app.state::<Browser>()).remove(&id);
        if let Some(why) = &trouble {
            eprintln!("intentic: a file was not opened in a tab: {}", why.detail());
        }
        let host = app.state::<Browser>().with_host_of(id, |label, host| {
            let tab = host.tabs.get_mut(id)?;
            tab.trouble = trouble.as_ref().map(Trouble::from);
            tab.loading = trouble.is_none();
            Some(label.to_string())
        });
        match host.flatten() {
            Some(label) => changed(&app, &label),
            // Its tab was closed as it came.
            None => lent::take_back(&app, id),
        }
    });
}

fn build(
    app: &AppHandle,
    host: &View,
    id: u32,
    init: &str,
    private: bool,
    place: Option<Place>,
) -> tauri::Result<View> {
    let host = match host {
        View::Webview(host) => host,
        #[cfg(target_os = "linux")]
        View::Engine(host) => {
            // Which takes what it was lent by itself, as that page's own (engine/page.rs).
            use super::engine::{open, Kind, FILES};
            let page = open(app, host, id, Kind::File { private }, FILES);
            return Ok(View::Engine(page));
        }
    };
    let window = host.window();
    let page = crate::windows::local_pages::tab_page(app, &label(id), init)
        // What a private window looked at is not kept by the page either.
        .incognito(private)
        .focused(false)
        .on_page_load({
            let app = app.clone();
            move |_, payload| {
                let loading = matches!(payload.event(), PageLoadEvent::Started);
                hear(&app, id, Word::Loading(loading));
            }
        })
        .on_navigation({
            let app = app.clone();
            move |url| goes(&app, id, url)
        })
        .on_new_window({
            let app = app.clone();
            move |url, _| {
                leaves(&app, id, &url);
                NewWindowResponse::Deny
            }
        });
    let page = window.add_child(
        drops::taught(pages::saves(app, page)),
        LogicalPosition::new(0.0, 0.0),
        pages::size_at(place),
    )?;
    let _ = page.hide();
    pages::lay_over(app, host, &page, id);
    menu::watch(app, &page, Some(id));
    drops::watch(app, &page, Onto::Tab(id));
    crate::frame::borders(&window, &page);
    Ok(View::Webview(page))
}

/// Whether the page itself goes to `url`: it stays in the app's bundle.
fn goes(app: &AppHandle, id: u32, url: &Url) -> bool {
    let stays = crate::windows::local_pages::stays_in_files_window(url);
    if !stays {
        leaves(app, id, url);
    }
    stays
}

fn says_drawn(url: &Url) -> bool {
    url.host_str() == Some("window")
        && url
            .query_pairs()
            .any(|(key, value)| key == "do" && value == "drawn")
}

/// The page's own word, a link in what the tab shows, or a file dropped on it.
pub(super) fn leaves(app: &AppHandle, id: u32, url: &Url) {
    match address::goes(url) {
        address::Goes::Here => opened_by_page(app, id, url.as_str()),
        address::Goes::System => {
            use tauri_plugin_opener::OpenerExt;
            let _ = app.opener().open_url(url.as_str(), None::<&str>);
        }
        // Of all a page of the app's may say, this one has only that it is drawn.
        address::Goes::App if says_drawn(url) => {
            crate::windows::chrome::page_drew(app, &label(id));
        }
        address::Goes::App => {}
        address::Goes::Refused => {
            drops::left_to_engine(app, id, url);
        }
    }
}

/// Whether a reload of tab `id` reads what it shows anew from the start, under a page of its own: what an archive held is a
/// copy, and one that was not opened has no page.
pub(super) fn starts_over(app: &AppHandle, tab: &Tab) -> bool {
    address::file(&tab.url).is_some()
        && (tab.trouble.is_some() || lent::of(app, tab.id).is_none_or(|lent| lent.unpacked))
}

/// The tab is gone, and what it was lent with it.
pub(super) fn gone(app: &AppHandle, id: u32) {
    lent::take_back(app, id);
    let label = label(id);
    crate::windows::chrome::forget_chrome(&label);
    crate::shown::forget(&label);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn a_tab_is_named_after_its_file_and_reads_nothing_until_it_is_looked_at() {
        let scan = tab(3, Path::new("/home/me/A scan.pdf"), true).unwrap();
        assert_eq!(scan.url, "file:///home/me/A%20scan.pdf");
        assert_eq!(scan.title.as_deref(), Some("A scan.pdf"));
        assert_eq!((scan.asleep, scan.loading), (true, false));
        assert!(tab(3, Path::new("scan.pdf"), false).is_none());
        let folder = tab(3, Path::new("/usr"), false).unwrap();
        assert_eq!(folder.url, "file:///usr/");
        assert_eq!(folder.title.as_deref(), Some("usr"));
    }

    #[test]
    fn a_page_of_a_file_says_that_it_is_drawn_and_no_more() {
        let says = |link: &str| says_drawn(&Url::parse(link).unwrap());
        assert!(says("intentic://window?do=drawn"));
        assert!(!says("intentic://window?do=close"));
        assert!(!says("intentic://local?do=drawn"));
        assert!(!says("intentic://signin"));
    }

    #[test]
    fn no_label_of_another_page_is_a_files() {
        assert!(is(&label(7)));
        for other in ["page-7", "editor-7", "browser-7", "files-7"] {
            assert!(!is(other), "{other}");
        }
    }
}
