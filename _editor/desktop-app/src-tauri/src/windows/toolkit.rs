//! WHAT IS DRAWN BY NEITHER A PAGE NOR THE APP, a page's menu, a list's choices, a tip and a page's own questions, in the
//! reader's look: by GTK round the app's webviews, and by the browser's engine, which is told the same colours.

use super::mode::palette;
use crate::state::{AppState, Mode, Worn};
use gtk::prelude::CssProviderExt;
use intentic_browser_wire::Shades;
use tauri::{AppHandle, Manager, Theme};

thread_local! {
    static SHEET: gtk::CssProvider = {
        let sheet = gtk::CssProvider::new();
        if let Some(screen) = gtk::gdk::Screen::default() {
            gtk::StyleContext::add_provider_for_screen(&screen, &sheet, gtk::STYLE_PROVIDER_PRIORITY_USER);
        }
        sheet
    };
}

/// Pure.
pub(crate) fn shades(worn: Worn) -> Shades {
    let opaque = |colour: u32| 0xFF00_0000 | colour;
    let of = palette(worn);
    Shades {
        plate: opaque(of.plate),
        picked: opaque(of.picked),
        ink: opaque(of.ink),
        faint: opaque(of.faint),
        line: opaque(of.line),
        main: opaque(of.main),
        on_main: opaque(of.on_main),
    }
}

/// Puts the look on GTK, as the app starts and each time it changes.
pub(crate) fn wear(app: &AppHandle) {
    let worn = app.state::<AppState>().worn();
    // Where the app is the whole screen no desktop has a light of its own, and GTK's was day under a dark app: its scroll
    // bars and fields, and what WebKit tells a page. On a desktop that light is the desktop's to say.
    if crate::machine::kiosk() {
        app.set_theme(Some(match worn.mode {
            Mode::Dark => Theme::Dark,
            Mode::Light => Theme::Light,
        }));
    }
    let _ = app.run_on_main_thread(move || {
        if let Err(error) = SHEET.with(|sheet| sheet.load_from_data(shades(worn).gtk().as_bytes()))
        {
            eprintln!("intentic: GTK took no colours: {error}");
        }
    });
}
