//! A PAGE PRINTED where the app picks the files (picks.rs), Intentic OS: no printer is seen from there and no folder of the
//! person's, so the engine's own dialog could only print into what no one else ever sees. A page is a PDF there instead,
//! handed over as any download is, however it came to be printed: by the person, or by its own script. Elsewhere the
//! engine asks by itself.
//!
//! A page that is a PDF already is fetched once more as it is: printed, it would be a picture of the viewer around it.
//!
//! The engine is told that nobody prints, and then asked for the PDF. Handing it the answer of a dialog instead, for the
//! job it makes of that, ended the whole program as the page was laid out (2026-12-28, 156.0.8078.159).

use crate::asks::ask;
use crate::client::of_page;
use crate::picks;
use crate::ui::{lent, on_ui, text};
use crate::wire::{About, Fetch, Word, say};
use cef::*;
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};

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

/// `browser` is gone.
pub fn left(browser: i32) {
    pdfs().remove(&browser);
}

/// An address without where on the page it leads.
fn without_place(url: &str) -> &str {
    url.split_once('#').map_or(url, |(page, _)| page)
}

/// A4, in inches.
const PAPER: (f64, f64) = (210.0 / 25.4, 297.0 / 25.4);

/// Dots an inch, as fine as a printer in a home.
const DOTS: i32 = 300;

fn paper(dots: i32) -> Size {
    let of = |inches: f64| (inches * f64::from(dots)) as i32;
    Size {
        width: of(PAPER.0),
        height: of(PAPER.1),
    }
}

/// The file a printed page is kept in, by the page's title: a `/` in it is no folder.
fn named(title: &str) -> String {
    let title = title.replace('/', "-");
    let title = title.trim();
    let bare = title.strip_suffix(".pdf").unwrap_or(title);
    format!("{}.pdf", if bare.is_empty() { "page" } else { bare })
}

/// Asks the app where the PDF of `browser` goes, and has it made there.
fn keep(browser: &mut Browser) {
    let Some(page) = of_page(Some(browser)) else {
        return;
    };
    let shown = browser.main_frame().map(|frame| text(&frame.url()));
    let pdf = pdfs().get(&browser.identifier()).cloned();
    if let (Some(pdf), Some(shown)) = (pdf, shown)
        && without_place(&shown) == pdf
        && let Some(host) = browser.host()
    {
        return host.start_download(Some(&CefString::from(pdf.as_str())));
    }
    let entry = browser
        .host()
        .and_then(|host| host.visible_navigation_entry());
    let title = entry.map_or_else(String::new, |entry| text(&entry.title()));
    let about = About::Download {
        page,
        url: String::new(),
        name: named(&title),
    };
    let browser = browser.clone();
    ask(about, Vec::new(), move |reply, _| {
        let Some(path) = reply.text else {
            return;
        };
        on_ui(move || {
            let Some(host) = browser.host() else {
                return say_kept(path, false);
            };
            let settings = PdfPrintSettings {
                paper_width: PAPER.0,
                paper_height: PAPER.1,
                prefer_css_page_size: 1,
                ..Default::default()
            };
            let to = CefString::from(path.as_str());
            host.print_to_pdf(Some(&to), Some(&settings), Some(&mut Kept::new()));
        });
    });
}

fn say_kept(path: String, is_made: bool) {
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
    struct Kept;

    impl PdfPrintCallback {
        fn on_pdf_print_finished(&self, path: Option<&CefString>, ok: i32) {
            say_kept(lent(path), ok == 1);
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
                keep(browser);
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
    fn a_printed_page_is_kept_by_its_title() {
        assert_eq!(named("Your order, 12/3"), "Your order, 12-3.pdf");
        assert_eq!(named(" form.pdf "), "form.pdf");
        assert_eq!(named(""), "page.pdf");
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
