//! FIND IN PAGE: the words looked for in a tab, in a field of the app's own page over what the tab shows
//! (split/PaneFind.vue), one for each of those side by side. What a page of the web's or on a file has of them its engine
//! marks and counts; what is read as a document (reading.rs) that page does itself, and says here what it found. The words
//! are kept with the tab, past the field's end, until its page goes elsewhere. WebView2 has a field, a count and keys of its
//! own for its pages, which are left to it.

use super::tabs::Tab;
use super::view::View;
use super::{ask, documents, focus_page, pages, said_by, tell, view_of, Ask, Browser};
use serde::Serialize;
use std::time::Duration;
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Find {
    pub text: String,
    /// The field is there.
    pub open: bool,
    /// How many places it stands at, once that is known.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub count: Option<u32>,
    /// Which of them the page is at, from 1; none is 0.
    pub at: u32,
    /// The page was loaded again since: nothing is marked in it.
    #[serde(skip)]
    pub stale: bool,
    /// How often a file that had none of it was looked through again.
    #[serde(skip)]
    again: u8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Way {
    Next,
    Back,
}

/// How long a page may take to say what is selected in it: past that the field is there without.
const SAYS_WITHIN: Duration = Duration::from_millis(200);
/// How often a file is looked through again, and how long after the last time.
const AGAIN: u8 = 12;
const AGAIN_AFTER: Duration = Duration::from_millis(700);
/// Longer than this it is no words to look for, but a passage somebody was reading.
const WORDS: usize = 120;

/// Answers what is selected. An engine looks on from the end of that, so the page is left at the start of it: what was
/// selected is the first to be found, and is selected again by then.
fn picked() -> String {
    format!(
        "const picked = getSelection(), text = String(picked);
        if (picked.rangeCount > 0 && text.trim() !== '' && text.length <= {WORDS} && !/[\\n\\r]/.test(text)) {{
            picked.collapseToStart();
        }}
        return text;"
    )
}

impl Find {
    /// Where they are is what it was for the words before, until that is known.
    fn looks_for(&mut self, text: String) {
        if text.is_empty() {
            (self.count, self.at) = (None, 0);
        }
        (self.text, self.again) = (text, 0);
    }

    /// Whether to look once more: a file's viewer draws it some time after its page is there, and nothing says when.
    fn looks_again(&mut self, is_file: bool) -> bool {
        let is_due = is_file && self.open && self.count == Some(0) && self.again < AGAIN;
        self.again += u8::from(is_due);
        is_due
    }

    /// The engine found `count` so far, or in all if this is the `whole` of it, and is at the one numbered `at`, which it
    /// says as 0 until it knows. Whether that is news.
    fn found(&mut self, count: u32, at: u32, whole: bool) -> bool {
        let before = (self.count, self.at);
        if whole || count > 0 {
            self.count = Some(count);
        }
        if at > 0 {
            self.at = at;
        }
        self.at = self.at.min(self.count.unwrap_or(0));
        before != (self.count, self.at)
    }
}

/// What is selected as words to look for: one line of them. Pure.
fn words_of(selected: &str) -> Option<String> {
    let words = selected.trim();
    let is_one = !words.is_empty() && !words.contains(['\n', '\r']);
    (is_one && words.chars().count() <= WORDS).then(|| words.to_string())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Shows {
    Page,
    /// A document, which the app's page draws and looks through.
    Document,
}

impl Shows {
    /// What `tab` has to look through, if it has: a sandbox has a search of its own, and a window no page.
    fn of(tab: &Tab) -> Option<Self> {
        if tab.reading.is_some() {
            return Some(Shows::Document);
        }
        let is_there = tab.is_site() && !tab.url.is_empty();
        (is_there && !tab.crashed && tab.trouble.is_none()).then_some(Shows::Page)
    }
}

fn shows(app: &AppHandle, id: u32) -> Option<Shows> {
    let browser = app.state::<Browser>();
    let shows = browser.with_host_of(id, |_, host| Shows::of(host.tabs.get(id)?));
    shows.flatten()
}

/// Changes what is looked for in tab `id`, and has its window's page know: the window it is in, and what is looked for now.
fn change(
    app: &AppHandle,
    id: u32,
    work: impl FnOnce(&mut Option<Find>),
) -> Option<(String, Find)> {
    let browser = app.state::<Browser>();
    let changed = browser.with_host_of(id, |label, host| {
        let tab = host.tabs.get_mut(id)?;
        work(&mut tab.find);
        Some((label.to_string(), tab.find.clone().unwrap_or_default()))
    });
    let (label, find) = changed.flatten()?;
    tell(app, &label);
    Some((label, find))
}

/// Has the engine look for `find` in tab `id`'s page, or go on from where it was in it.
fn look(app: &AppHandle, id: u32, find: &Find, step: Option<Way>) {
    if shows(app, id) != Some(Shows::Page) {
        return;
    }
    if let Some(page) = view_of(app, id) {
        if find.open && !find.text.is_empty() {
            pages::find(&page, id, &find.text, step);
        } else {
            pages::find_end(&page);
        }
    }
}

/// The field over tab `id`, with what is selected in its page in it, or else what was looked for last.
pub(super) fn open(app: &AppHandle, id: u32) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let picked = match shows(&app, id) {
            None => return,
            Some(Shows::Document) => None,
            Some(Shows::Page) => {
                let Some(page) = view_of(&app, id) else {
                    return;
                };
                if searches_itself(&app, id, &page).await {
                    return;
                }
                if pages::finds_itself(&page) {
                    return own_field(&page);
                }
                let selected = tokio::time::timeout(SAYS_WITHIN, said_by(&page, &picked())).await;
                selected.ok().and_then(|selected| words_of(&selected))
            }
        };
        let mut is_new = false;
        let opened = change(&app, id, |find| {
            let find = find.get_or_insert_default();
            is_new = !std::mem::replace(&mut find.open, true) || picked.is_some();
            if let Some(text) = picked {
                find.looks_for(text);
            }
        });
        if let Some((label, find)) = opened {
            ask(&app, &label, Ask::Find);
            if is_new {
                look(&app, id, &find, None);
            }
        }
    });
}

/// Whether tab `id` is on a file whose viewer has a search of its own, which is there now, with the keyboard in it
/// (local/tab/ownSearch.ts).
async fn searches_itself(app: &AppHandle, id: u32, page: &View) -> bool {
    if super::view::of(app, &documents::label(id)).is_none() {
        return false;
    }
    let focused = page.clone();
    // Its viewer takes the keys only with the keyboard in it.
    let _ = app.run_on_main_thread(move || {
        focused.set_focus();
    });
    let asked = said_by(
        page,
        "return String(!document.dispatchEvent(new Event('intentic-search', { cancelable: true })));",
    );
    asked.await == "true"
}

/// The engine's own field, in its own page.
fn own_field(page: &View) {
    let page = page.clone();
    let _ = page.app_handle().clone().run_on_main_thread(move || {
        page.set_focus();
        pages::find_own(&page);
    });
}

/// Looks for `text` in tab `id`, as it is written in the field.
pub(super) fn begin(app: &AppHandle, id: u32, text: String) {
    let changed = change(app, id, |find| {
        let find = find.get_or_insert_default();
        find.looks_for(text);
        find.open = true;
    });
    if let Some((_, find)) = changed {
        look(app, id, &find, None);
    }
}

/// To the next place the words stand at, or the one before. With nothing looked for yet, the field is there to say what.
pub(super) fn step(app: &AppHandle, id: u32, way: Way) {
    let is_drawn_here = shows(app, id) == Some(Shows::Document);
    let (mut is_known, mut is_open) = (false, false);
    let changed = change(app, id, |find| {
        if let Some(find) = find.as_mut().filter(|find| !find.text.is_empty()) {
            (is_known, is_open) = (true, find.open);
            find.open = true;
            // The engine says itself where it went.
            if let (Some(count @ 1..), true) = (find.count, is_drawn_here && find.at > 0) {
                find.at = match way {
                    Way::Next => find.at % count + 1,
                    Way::Back => (find.at + count - 2) % count + 1,
                };
            }
        }
    });
    let Some((label, find)) = changed.filter(|_| is_known) else {
        return open(app, id);
    };
    if !is_open {
        ask(app, &label, Ask::Find);
    }
    look(app, id, &find, is_open.then_some(way));
}

/// The field goes, and the words stay selected where the page is at them, which has the keyboard again.
pub(super) fn end(app: &AppHandle, id: u32) {
    let ended = change(app, id, |find| {
        if let Some(find) = find {
            find.open = false;
        }
    });
    let Some((label, find)) = ended else {
        return;
    };
    look(app, id, &find, None);
    // A document is the app's page's own.
    if shows(app, id) == Some(Shows::Page) {
        focus_page(app, &label);
    }
}

/// What was found of the words in tab `id`, `at` being the one it is at and `whole` said of the last word on it.
pub(super) fn found(app: &AppHandle, id: u32, count: u32, at: u32, whole: bool) {
    let browser = app.state::<Browser>();
    let heard = browser.with_host_of(id, |label, host| {
        let tab = host.tabs.get_mut(id)?;
        let is_file = tab.url.starts_with("file:");
        let find = tab.find.as_mut();
        let find = find.filter(|find| find.open && !find.text.is_empty())?;
        let news = find.found(count, at, whole).then(|| label.to_string());
        let again = (whole && find.looks_again(is_file)).then(|| find.text.clone());
        Some((news, again))
    });
    let Some((news, again)) = heard.flatten() else {
        return;
    };
    if let Some(label) = news {
        tell(app, &label);
    }
    if let Some(text) = again {
        look_again(app, id, text);
    }
}

/// Looks through tab `id` once more in a while, if `text` is still looked for and still nowhere.
fn look_again(app: &AppHandle, id: u32, text: String) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(AGAIN_AFTER).await;
        let browser = app.state::<Browser>();
        let find = browser.with_host_of(id, |_, host| host.tabs.get(id)?.find.clone());
        let find = find.flatten();
        if let Some(find) = find.filter(|find| find.text == text && find.count == Some(0)) {
            is_over(&app, id);
            look(&app, id, &find, None);
        }
    });
}

/// Tab `id`'s page goes, elsewhere or to be loaded again. An engine would go on through what comes.
pub(super) fn is_over(app: &AppHandle, id: u32) {
    if let Some(page) = view_of(app, id) {
        pages::find_end(&page);
    }
}

/// Tab `id`'s page has loaded: if that was again, what is looked for is marked in it again.
pub(super) fn loaded(app: &AppHandle, id: u32) {
    let browser = app.state::<Browser>();
    let again = browser.with_host_of(id, |_, host| {
        let find = host.tabs.get_mut(id)?.find.as_mut()?;
        let is_stale = std::mem::take(&mut find.stale);
        find.again = 0;
        (is_stale && find.open).then(|| find.clone())
    });
    if let Some(find) = again.flatten() {
        look(app, id, &find, None);
    }
}

#[cfg(test)]
mod tests {
    use super::super::reading::Reading;
    use super::super::tabs::{Drawn, Program};
    use super::*;

    #[test]
    fn a_line_somebody_selected_is_what_they_look_for() {
        assert_eq!(words_of("  high water "), Some("high water".into()));
        for none in ["", "  ", "one\ntwo", "a line\r\n of two"] {
            assert_eq!(words_of(none), None, "{none:?}");
        }
        assert_eq!(words_of(&"ł".repeat(WORDS)), Some("ł".repeat(WORDS)));
        assert_eq!(words_of(&"ł".repeat(WORDS + 1)), None);
    }

    /// An engine counts as it goes, and says which it is at when it knows.
    #[test]
    fn a_count_is_taken_as_far_as_it_goes() {
        let mut find = Find::default();
        find.looks_for("tide".into());
        assert!(!find.found(0, 0, false), "nothing yet is not nothing");
        assert_eq!((find.count, find.at), (None, 0));
        assert!(find.found(1, 1, false));
        assert!(find.found(17, 0, true));
        assert_eq!((find.count, find.at), (Some(17), 1));
        assert!(!find.found(17, 1, true));

        // One letter on, there are fewer.
        find.found(17, 9, true);
        find.looks_for("tides".into());
        assert_eq!((find.count, find.at), (Some(17), 9));
        assert!(find.found(2, 0, false));
        assert_eq!((find.count, find.at), (Some(2), 2));
        find.looks_for("tidx".into());
        assert!(find.found(0, 0, true));
        assert_eq!((find.count, find.at), (Some(0), 0));
        find.looks_for(String::new());
        assert_eq!((find.count, find.at), (None, 0));
    }

    #[test]
    fn a_file_with_none_of_it_is_looked_through_again_but_not_for_ever() {
        let mut find = Find {
            open: true,
            ..Find::default()
        };
        find.looks_for("tide".into());
        assert!(!find.looks_again(true), "it was not looked through yet");
        find.found(0, 0, true);
        assert!(!find.looks_again(false), "a page of the web's is drawn");
        let times = (0..100).filter(|_| find.looks_again(true)).count();
        assert_eq!(times, usize::from(AGAIN));
        find.looks_for("tides".into());
        assert!(find.looks_again(true));
        find.found(3, 1, true);
        assert!(!find.looks_again(true));
    }

    #[test]
    fn only_what_has_words_to_look_through_is_looked_through() {
        let site = Tab::new(1, "https://harbour.example/tides");
        assert_eq!(Shows::of(&site), Some(Shows::Page));
        let file = Tab::new(1, "file:///home/me/notes.md");
        assert_eq!(Shows::of(&file), Some(Shows::Page));
        let read = Tab {
            reading: Some(Reading {
                at: 0.0,
                here: true,
            }),
            ..site.clone()
        };
        assert_eq!(Shows::of(&read), Some(Shows::Document));
        for none in [
            Tab::new(1, ""),
            Tab::drawn(1, "https://app.intentic.dev/s/a", Drawn::Editor, None),
            Tab::standing(1, Program::Folder, 7, "Downloads"),
            Tab {
                crashed: true,
                ..site
            },
        ] {
            assert_eq!(Shows::of(&none), None, "{none:?}");
        }
    }
}
