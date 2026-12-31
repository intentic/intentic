//! A PAGE PRINTED where the app picks the files (picks.rs), Intentic OS: no printer is seen from there and no folder of the
//! person's, so the engine's own dialog could only print into what no one else ever sees. The app is asked instead
//! ([`About::Print`]) and the page is laid out as a PDF into the file it names, however it came to be printed: by the
//! person, or by its own script. What becomes of that PDF is the app's: a printer's, on a sheet of its own the person
//! answers, or a download. While that sheet is up the page is kept as it was and laid out anew as they say. Elsewhere the
//! engine asks by itself.
//!
//! A page that is a PDF already is fetched once more as it is: printed, it would be a picture of the viewer around it.
//!
//! The engine is told that nobody prints, and then asked for the PDF. Handing it the answer of a dialog instead, for the
//! job it makes of that, ended the whole program as the page was laid out (2026-12-28, 156.0.8078.159). It says which page
//! prints and not which frame of it, and lays out the page alone: a frame that prints itself has the page around it printed.

use crate::asks::ask;
use crate::client::of_page;
use crate::picks;
use crate::popup;
use crate::ui::{lent, on_ui, text};
use crate::windows::{self, Who};
use crate::wire::{About, Fetch, Reply, Sheet, Word, say};
use cef::*;
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

pub fn handler() -> Option<PrintHandler> {
    picks::are_by_the_app().then(Prints::new)
}

/// By browser, the address of the PDF that came last for the whole of it.
static PDFS: LazyLock<Mutex<HashMap<i32, String>>> = LazyLock::new(Mutex::default);

fn pdfs() -> MutexGuard<'static, HashMap<i32, String>> {
    PDFS.lock().unwrap_or_else(PoisonError::into_inner)
}

/// A document of `kind` came from `url` for the whole of `browser`. It may yet be a download, and what was there stays.
pub fn came(browser: i32, url: &str, kind: &str) {
    if kind.eq_ignore_ascii_case("application/pdf") {
        pdfs().insert(browser, without_place(url).to_string());
    } else {
        pdfs().remove(&browser);
    }
}

/// An address without where on the page it leads.
fn without_place(url: &str) -> &str {
    url.split_once('#').map_or(url, |(page, _)| page)
}

/// What `browser` shows, but for where on it.
fn shown(browser: &Browser) -> String {
    let url = browser.main_frame().map(|frame| text(&frame.url()));
    without_place(&url.unwrap_or_default()).to_string()
}

/// A4.
const SHEET: Sheet = Sheet {
    width: 210.0,
    height: 297.0,
    across: false,
    ground: false,
};

/// Millimetres in an inch.
const INCH: f64 = 25.4;

/// Dots an inch, as fine as a printer in a home.
const DOTS: i32 = 300;

fn paper(dots: i32) -> Size {
    let of = |length: f64| (length / INCH * f64::from(dots)) as i32;
    Size {
        width: of(SHEET.width),
        height: of(SHEET.height),
    }
}

/// A page the app was asked to have printed.
struct Held {
    browser: Browser,
    /// What it showed then: gone on to another address, it is not laid out as what was asked for.
    shown: String,
    pdf: Option<String>,
    is_popup: bool,
    /// Only the one it was asked for is made.
    is_once: bool,
}

thread_local! {
    static HELD: RefCell<HashMap<u64, Held>> = RefCell::default();
    static NEXT: Cell<u64> = const { Cell::new(1) };
    /// The browsers the person asked to print by hand, whose answer the engine takes its time to ask for.
    static BY_HAND: RefCell<HashMap<i32, Instant>> = RefCell::default();
    /// The windows a page opened that are to be gone once they are printed: most ask for both in one breath.
    static CLOSING: RefCell<Vec<i32>> = RefCell::default();
}

/// How long after the person asked for it a page may take to be printed.
const HEEDED: Duration = Duration::from_secs(20);

/// The person asked for `browser` to be printed, and no script of its.
pub fn by_hand(browser: &Browser) {
    BY_HAND.with_borrow_mut(|them| them.insert(browser.identifier(), Instant::now()));
}

/// Prints `browser` as the person asked.
pub fn print(browser: &Browser) {
    if let Some(host) = browser.host() {
        by_hand(browser);
        host.print();
    }
}

/// Asks the app what becomes of `browser`, which is to be printed.
fn asked(browser: &mut Browser) {
    let Some(page) = of_page(Some(browser)) else {
        return;
    };
    let number = browser.identifier();
    let is_popup = matches!(windows::who(number), Some(Who::Popup(_)));
    let hand = BY_HAND.with_borrow_mut(|them| them.remove(&number));
    let shown = shown(browser);
    let pdf = pdfs().get(&number).filter(|pdf| **pdf == shown).cloned();
    let entry = browser
        .host()
        .and_then(|host| host.visible_navigation_entry());
    let print = NEXT.get();
    NEXT.set(print + 1);
    let about = About::Print {
        page,
        print,
        popup: is_popup,
        title: entry.map_or_else(String::new, |entry| text(&entry.title())),
        pdf: pdf.clone(),
        by_hand: hand.is_some_and(|since| since.elapsed() < HEEDED),
    };
    let held = Held {
        browser: browser.clone(),
        shown,
        pdf,
        is_popup,
        is_once: true,
    };
    HELD.with_borrow_mut(|all| all.insert(print, held));
    ask(about, Vec::new(), move |reply, _| {
        on_ui(move || answered(print, reply));
    });
}

fn answered(print: u64, reply: Reply) {
    let of = |held: &Held| (held.browser.clone(), held.pdf.clone(), held.is_popup);
    let Some((browser, pdf, is_popup)) = HELD.with_borrow(|all| all.get(&print).map(of)) else {
        if let Some(path) = reply.text {
            // It went before it was answered.
            say_made(path, false);
        }
        return;
    };
    if let Some(pdf) = pdf {
        if let (true, Some(host)) = (reply.yes, browser.host()) {
            host.start_download(Some(&CefString::from(pdf.as_str())));
        }
        return ends(print);
    }
    let Some(path) = reply.text else {
        return ends(print);
    };
    if reply.yes {
        HELD.with_borrow_mut(|all| {
            if let Some(held) = all.get_mut(&print) {
                held.is_once = false;
            }
        });
        // The sheet the person answers is over the page that opened it, which this would hide.
        if is_popup {
            on_screen(&browser, false);
        }
    }
    laid(print, path, reply.sheet.unwrap_or(SHEET), true);
}

/// Lays out what `print` asked for into `path`, on this `sheet`, which the person said.
pub fn lay(print: u64, path: String, sheet: Sheet) {
    laid(print, path, sheet, false);
}

/// The same; `is_theirs`, on the sheet the page says in its own style, where it says any.
fn laid(print: u64, path: String, sheet: Sheet, is_theirs: bool) {
    let of = |held: &Held| (shown(&held.browser) == held.shown).then(|| held.browser.host());
    let host = HELD
        .with_borrow(|all| all.get(&print).and_then(of))
        .flatten();
    let Some(host) = host else {
        say_made(path, false);
        return once(print);
    };
    let settings = PdfPrintSettings {
        landscape: i32::from(sheet.across),
        print_background: i32::from(sheet.ground),
        paper_width: sheet.width / INCH,
        paper_height: sheet.height / INCH,
        prefer_css_page_size: i32::from(is_theirs),
        ..Default::default()
    };
    let to = CefString::from(path.as_str());
    host.print_to_pdf(Some(&to), Some(&settings), Some(&mut Made::new(print)));
}

/// `print` was laid out, or could not be, and is over where that was all of it.
fn once(print: u64) {
    if HELD.with_borrow(|all| all.get(&print).is_some_and(|held| held.is_once)) {
        ends(print);
    }
}

/// Nothing more is laid out of `print`. A window that wanted to close goes now, and any other is on screen again.
pub fn ends(print: u64) {
    let (gone, is_held) = HELD.with_borrow_mut(|all| {
        let gone = all.remove(&print);
        let number = gone.as_ref().map(|gone| gone.browser.identifier());
        let is_held = all
            .values()
            .any(|held| Some(held.browser.identifier()) == number);
        (gone, is_held)
    });
    let Some(gone) = gone.filter(|gone| gone.is_popup && !is_held) else {
        return;
    };
    let number = gone.browser.identifier();
    if CLOSING.with_borrow(|closing| closing.contains(&number)) {
        if let Some(host) = gone.browser.host() {
            on_ui(move || host.close_browser(1));
        }
    } else if !gone.is_once {
        on_screen(&gone.browser, true);
    }
}

/// Whether `browser`, a window a page opened, waits with closing until it is printed. It is out of sight meanwhile.
pub fn holds(browser: &Browser) -> bool {
    let number = browser.identifier();
    let is_held = HELD.with_borrow(|all| {
        all.values()
            .any(|held| held.is_popup && held.browser.identifier() == number)
    });
    if is_held {
        CLOSING.with_borrow_mut(|closing| closing.push(number));
        on_screen(browser, false);
    }
    is_held
}

fn on_screen(browser: &Browser, on: bool) {
    let mut browser = browser.clone();
    let is_seen = of_page(Some(&mut browser)).is_some_and(popup::are_seen);
    let view = browser_view_get_for_browser(Some(&mut browser));
    if let Some(window) = view.and_then(|view| view.window()).filter(|_| is_seen) {
        if on {
            window.show();
        } else {
            window.hide();
        }
    }
}

/// `browser` is gone, and what of it was to be printed.
pub fn left(browser: i32) {
    pdfs().remove(&browser);
    BY_HAND.with_borrow_mut(|them| them.remove(&browser));
    CLOSING.with_borrow_mut(|closing| closing.retain(|one| *one != browser));
    let gone: Vec<Held> = HELD.with_borrow_mut(|all| {
        let its = all.extract_if(|_, held| held.browser.identifier() == browser);
        its.map(|(_, held)| held).collect()
    });
    drop(gone);
}

/// The engine ends, and waits for nothing that is printed.
pub fn end() {
    let gone = HELD.take();
    drop(gone);
}

fn say_made(path: String, is_made: bool) {
    let received = std::fs::metadata(&path).map_or(0, |file| file.len());
    let state = if is_made && received > 0 {
        Fetch::Done
    } else {
        eprintln!("intentic-browser: a page could not be printed into {path}");
        Fetch::Failed
    };
    say(Word::Fetched {
        path,
        received,
        total: None,
        state,
    });
}

wrap_pdf_print_callback! {
    struct Made {
        print: u64,
    }

    impl PdfPrintCallback {
        fn on_pdf_print_finished(&self, path: Option<&CefString>, ok: i32) {
            say_made(lent(path), ok == 1);
            once(self.print);
        }
    }
}

wrap_print_handler! {
    struct Prints;

    impl PrintHandler {
        // A printer without paper is none, and then nobody is asked.
        fn on_print_settings(&self, _browser: Option<&mut Browser>, settings: Option<&mut PrintSettings>, _get_defaults: i32) {
            if let Some(settings) = settings {
                let paper = paper(DOTS);
                let all = Rect { x: 0, y: 0, width: paper.width, height: paper.height };
                settings.set_dpi(DOTS);
                settings.set_printer_printable_area(Some(&paper), Some(&all), 1);
            }
        }

        fn on_print_dialog(
            &self,
            browser: Option<&mut Browser>,
            _has_selection: i32,
            _callback: Option<&mut PrintDialogCallback>,
        ) -> i32 {
            if let Some(browser) = browser {
                asked(browser);
            }
            0
        }

        fn pdf_paper_size(&self, _browser: Option<&mut Browser>, device_units_per_inch: i32) -> Size {
            paper(device_units_per_inch)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_sheet_is_as_large_as_a4_in_the_dots_of_a_printer() {
        let Size { width, height } = paper(DOTS);
        assert_eq!((width, height), (2480, 3507));
    }

    #[test]
    fn a_browser_shows_a_pdf_until_another_document_comes() {
        let pdf = || pdfs().get(&-1).cloned();
        came(-1, "https://a.test/b.pdf#page=2", "application/pdf");
        assert_eq!(pdf().as_deref(), Some("https://a.test/b.pdf"));
        came(-1, "https://a.test/", "text/html");
        assert_eq!(pdf(), None);
    }
}
