//! A PAGE PRINTED on Intentic OS, where the engine sees no printer and none of the person's folders (container.rs): it asks,
//! lays the page out into a file the app names, and does so again as the paper on the person's sheet changes (printing.rs). With nobody to
//! answer one, the PDF is among the downloads.
//!
//! A page of the app's own, a sandbox's or one on a file, prints what it shows by handing the app the PDF itself, a download
//! whose name begins with [`MARK`], or by a window at [`WINDOW`] that holds only what is to be printed, which nobody sees. It
//! does so where [`script`] says that this is heard.

use super::super::{downloads, printing, Browser};
use super::{answer, by_device, container, fetches, send, with_page};
use intentic_browser_wire::{Order, Reply, Sheet};
use std::path::PathBuf;
use std::time::Instant;
use tauri::{AppHandle, Manager};

/// Begins the name of a PDF an own page of the app's has printed.
const MARK: &str = "intentic-print~";
/// Where a window is that such a page has printed, on its side where it ends in [`ACROSS`].
const WINDOW: &str = "about:blank#intentic-print";
const ACROSS: &str = "-across";

/// Said in every page of the app's own, before anything of its.
pub(super) fn script() -> Option<String> {
    container::is_wanted().then(|| "window.intenticPrints = true;".to_string())
}

/// Page `id` is to be printed, or the window it opened (`popup`), under the engine's number `print` for it.
pub(super) struct Asked {
    pub id: u32,
    pub print: u64,
    pub title: String,
    pub pdf: Option<String>,
    pub by_hand: bool,
}

pub(super) fn asked(app: &AppHandle, ask: u64, asked: Asked) {
    let Asked {
        id,
        print,
        title,
        pdf,
        by_hand,
    } = asked;
    let to = |file: PathBuf| Some(fetches::to(app, file).to_string_lossy().into_owned());
    // The assistant's own page is in no tab, and has no place for a sheet.
    let tab = app
        .state::<Browser>()
        .with_host_of(id, |_, host| {
            let tab = host.tabs.get(id)?;
            Some((tab.agent, tab.title.clone()))
        })
        .flatten();
    let is_kept = tab
        .as_ref()
        .is_none_or(|(agents, _)| printing::keeps(by_hand, *agents, worked(app, id)));
    let title = match tab {
        Some((_, Some(called))) if title.trim().is_empty() => called,
        _ => title,
    };
    let reply = match pdf {
        // It comes as a download, among them or to its sheet ([`file`]).
        Some(_) if is_kept => Reply {
            yes: true,
            ..Reply::default()
        },
        None if is_kept => {
            let name = printing::named(&title);
            let file = downloads::begin(app, Some(id), "", name.as_ref());
            Reply {
                text: file.and_then(to),
                ..Reply::default()
            }
        }
        _ if !printing::may_open(app, id, by_hand) => Reply::default(),
        Some(url) => {
            printing::awaits(app, id, &url, &title);
            Reply {
                yes: true,
                ..Reply::default()
            }
        }
        None => {
            let across = with_page(app, id, |page| std::mem::take(&mut page.prints_across));
            let (file, sheet) =
                printing::opens(app, id, &title, Some(print), across.unwrap_or_default());
            Reply {
                yes: true,
                text: to(file),
                sheet: Some(sheet.into()),
                ..Reply::default()
            }
        }
    };
    answer(app, ask, reply);
}

/// How long ago an agent last did something in tab `id`.
fn worked(app: &AppHandle, id: u32) -> Option<std::time::Duration> {
    let browser = app.state::<Browser>();
    let used = browser.stands().used_at(id);
    let last = used.max(by_device::worked_at(app, id));
    last.map(|last| Instant::now().saturating_duration_since(last))
}

/// Where a download of page `id`'s goes that is to be printed: from `url`, which its sheet waits for, or by a `name` that
/// says so.
pub(super) fn file(app: &AppHandle, id: u32, url: &str, name: &str) -> Option<PathBuf> {
    if let Some(file) = printing::fetched_to(app, id, url) {
        return Some(file);
    }
    let title = own_name(app, id, name)?;
    let browser = app.state::<Browser>();
    let is_tab = browser.with_host_of(id, |_, host| host.tabs.has(id)) == Some(true);
    if !is_tab || !printing::may_open(app, id, true) {
        return None;
    }
    Some(printing::opens(app, id, title, None, false).0)
}

/// What a file is called that page `id` of the app's own has printed. A site's is called what the site says.
pub(super) fn own_name<'name>(app: &AppHandle, id: u32, name: &'name str) -> Option<&'name str> {
    let title = name.strip_prefix(MARK)?;
    let is_own = with_page(app, id, |page| page.is_own()) == Some(true);
    (is_own && container::is_wanted()).then_some(title)
}

/// Whether page `id` of the app's own opens a window at `url` only to have it printed.
pub(super) fn is_window(app: &AppHandle, id: u32, url: &str) -> bool {
    let Some(rest) = url.strip_prefix(WINDOW) else {
        return false;
    };
    let is_it = container::is_wanted() && (rest.is_empty() || rest == ACROSS);
    is_it
        && with_page(app, id, |page| {
            page.prints_across = rest == ACROSS;
            page.is_own()
        }) == Some(true)
}

/// Lays out what `print` asked for into `file`, on this `sheet`.
pub fn lay_out(app: &AppHandle, print: u64, file: PathBuf, sheet: Sheet) {
    let path = fetches::to(app, file).to_string_lossy().into_owned();
    send(app, Order::LayOut { print, path, sheet });
}

/// Nothing more is.
pub fn print_ends(app: &AppHandle, print: u64) {
    send(app, Order::PrintEnds { print });
}

/// Page `id` is printed as by the keys for it.
pub fn print(app: &AppHandle, id: u32) {
    send(app, Order::Print { page: id });
}
