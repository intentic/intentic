//! WHAT A PAGE HAS THE ENGINE FETCH TO KEEP: the app says into which file, and hears how far it is until it ends, by that
//! file. Until it is whole it is another beside it, so nothing takes half of one for all of it.

use crate::asks::ask;
use crate::client::of_page;
use crate::ui::{later, lent, on_ui, text};
use crate::windows;
use crate::wire::{About, Fetch, Word, say};
use cef::*;
use std::cell::RefCell;
use std::collections::HashMap;

wrap_download_handler! {
    pub struct Downloads;

    impl DownloadHandler {
        // Left unsaid it is no, and every link to a file does nothing.
        fn can_download(&self, _browser: Option<&mut Browser>, _url: Option<&CefString>, _method: Option<&CefString>) -> i32 {
            1
        }

        fn on_before_download(
            &self,
            browser: Option<&mut Browser>,
            item: Option<&mut DownloadItem>,
            suggested_name: Option<&CefString>,
            callback: Option<&mut BeforeDownloadCallback>,
        ) -> i32 {
            let from = browser.as_ref().map(|browser| browser.identifier());
            let (Some(from), Some(page), Some(item), Some(callback)) = (from, of_page(browser), item, callback.cloned()) else {
                return 0;
            };
            let about = About::Download { page, url: text(&item.url()), name: lent(suggested_name) };
            let which = Which::of(item);
            ask(about, Vec::new(), move |reply, _| {
                // Let go of unanswered, it is not fetched.
                if let Some(path) = reply.text {
                    on_ui(move || {
                        let to = CefString::from(part_of(&path).as_str());
                        let one = Fetching { path, from, total: None, stop: None };
                        FETCHING.with_borrow_mut(|fetching| fetching.insert(which, one));
                        callback.cont(Some(&to), 0);
                    });
                }
            });
            1
        }

        fn on_download_updated(
            &self,
            _browser: Option<&mut Browser>,
            item: Option<&mut DownloadItem>,
            callback: Option<&mut DownloadItemCallback>,
        ) {
            let Some(item) = item else {
                return;
            };
            let state = if item.is_complete() == 1 {
                Fetch::Done
            } else if item.is_canceled() == 1 {
                Fetch::Stopped
            } else if item.is_interrupted() == 1 {
                Fetch::Failed
            } else {
                Fetch::Going
            };
            let total = u64::try_from(item.total_bytes()).ok().filter(|total| *total > 0);
            let which = Which::of(item);
            let path = FETCHING.with_borrow_mut(|fetching| {
                if state != Fetch::Going {
                    return fetching.remove(&which).map(|one| (one.path, one.from));
                }
                fetching.get_mut(&which).map(|one| {
                    one.stop = callback.cloned();
                    one.total = total;
                    (one.path.clone(), one.from)
                })
            });
            if let Some((path, from)) = path {
                let state = if state == Fetch::Done { whole(&path) } else { state };
                let received = u64::try_from(item.received_bytes()).unwrap_or(0);
                say(Word::Fetched { path, received, total, state });
                if state != Fetch::Going {
                    windows::fetched(from);
                }
            }
        }
    }
}

/// Which download it is: each profile numbers its own, and no two begin at once.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
struct Which(u32, i64);

impl Which {
    fn of(item: &DownloadItem) -> Self {
        Which(item.id(), item.start_time().val)
    }
}

struct Fetching {
    /// The file it goes to, as the app said.
    path: String,
    /// The browser it began in.
    from: i32,
    total: Option<u64>,
    stop: Option<DownloadItemCallback>,
}

/// What there is of the file `path` until all of it is there.
fn part_of(path: &str) -> String {
    format!("{path}.part")
}

/// All of it is there, so it takes its name.
fn whole(path: &str) -> Fetch {
    match std::fs::rename(part_of(path), path) {
        Ok(()) => Fetch::Done,
        Err(error) => {
            eprintln!("intentic-browser: {path} was fetched and cannot take its name: {error}");
            Fetch::Failed
        }
    }
}

thread_local! {
    static FETCHING: RefCell<HashMap<Which, Fetching>> = RefCell::default();
}

/// Ends the download that goes to `path`.
pub fn stop(path: &str) {
    // It is said to have ended before this returns.
    let stop = FETCHING.with_borrow(|fetching| {
        let one = fetching.values().find(|one| one.path == path)?;
        one.stop.clone()
    });
    if let Some(stop) = stop {
        stop.cancel();
    }
}

/// How often a file the engine writes by itself is looked at, in milliseconds, and how many times before it is given up.
const LOOKS: (i64, u32) = (300, 400);

/// The engine writes `path` by itself, a PDF with its form filled in, and says nothing of it: it is whole once it is there
/// and grew no more.
pub fn written(path: String) {
    look(path, 0, LOOKS.1);
}

fn look(path: String, had: u64, left: u32) {
    later(LOOKS.0, move || {
        let has = std::fs::metadata(&path).map_or(0, |file| file.len());
        let state = match (has, left) {
            (1.., _) if has == had => Fetch::Done,
            (_, 0) => Fetch::Failed,
            _ => return look(path, has, left - 1),
        };
        say(Word::Fetched {
            path,
            received: has,
            total: None,
            state,
        });
    });
}

/// Whether anything that began in browser `from` is on its way: the engine lets go of it with that browser.
pub fn are_from(from: i32) -> bool {
    FETCHING.with_borrow(|fetching| fetching.values().any(|one| one.from == from))
}

/// Browser `from` is gone, and what was on its way in it.
pub fn left(from: i32) {
    let lost: Vec<Fetching> = FETCHING.with_borrow_mut(|fetching| {
        let its = fetching.extract_if(|_, one| one.from == from);
        its.map(|(_, one)| one).collect()
    });
    for one in lost {
        let (path, total) = (one.path, one.total);
        say(Word::Fetched {
            path,
            received: 0,
            total,
            state: Fetch::Failed,
        });
    }
}
