//! THE LANGUAGE OF THIS PC, ON INTENTIC OS (2026-12-29): what the lock screen, the recovery menu and a locked disk speak, which
//! are there before the app is or without it. Nobody sets it twice. The installer asks for it, the app comes up in it, and the
//! language a person then picks in the app (windows/prefs.rs) is this PC's from then on: `ic os language set`.

use super::{change, off_thread, owned, CHANGE_LIMIT};
use crate::os;

/// What the installer was told where it was told nothing.
const ENGLISH: &str = "en";

/// Pure.
fn set_args(language: &str) -> Vec<String> {
    owned(&["os", "language", "set", language])
}

/// The first language of a `LANGUAGE`. Pure.
fn first_of(told: &str) -> &str {
    match told.split(':').next() {
        Some(first) if !first.is_empty() => first,
        _ => ENGLISH,
    }
}

/// The language this PC had as its session began, which the system tells every program of it. None on any other computer.
pub(crate) fn given() -> Option<String> {
    os::is_intentic_os()
        .then(|| first_of(&std::env::var("LANGUAGE").unwrap_or_default()).to_string())
}

/// The language the reader has chosen in the app, as the app starts: this PC's too, had it been out of reach when they did.
pub(crate) fn start(chosen: Option<String>) {
    if let Some(chosen) = chosen.filter(|chosen| given().is_some_and(|given| given != *chosen)) {
        follow(&chosen);
    }
}

/// Makes `language` this PC's, off the caller's thread. A language the system has no words in leaves it as it is.
pub(crate) fn follow(language: &str) {
    if !os::is_intentic_os() {
        return;
    }
    let args = set_args(language);
    tauri::async_runtime::spawn(async move {
        if let Err(why) = off_thread(move |image| change(image, &args, CHANGE_LIMIT)).await {
            eprintln!("intentic: this PC keeps its language: {why}");
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_language_is_set_in_ics_words() {
        assert_eq!(set_args("pl"), ["os", "language", "set", "pl"]);
    }

    #[test]
    fn a_session_is_in_the_first_language_it_is_told_and_in_english_when_it_is_told_none() {
        assert_eq!(first_of("pl:en"), "pl");
        assert_eq!(first_of("de"), "de");
        assert_eq!(first_of(""), "en");
    }
}
