//! The web's own sentences, in the reader's language, for the words the core puts in rows itself (a card's status, a
//! tool's "3 matches", a notice worded from its code). `catalog.rs` holds them, generated from the web's catalogs by
//! `_editor/android-app/scripts/strings.mjs` for the keys `words.keys` lists; this picks the language, the plural form
//! by the web's own rules, and fills the `{name}` placeholders straight into a row's text without a string per word.

use super::Builder;
use std::sync::atomic::{AtomicU8, Ordering};

/// One piece of a message: words, or a placeholder's name.
pub enum Piece {
    T(&'static str),
    N(&'static str),
}

/// A catalog message in each language, in [`LOCALES`] order: its forms (one, or a plural's), each a list of pieces. A
/// language that lacks it is empty and falls back to English, as the web does.
pub struct Word(pub [&'static [&'static [Piece]]; 5]);

/// The languages, in the order a [`Word`] holds them: the web's (`_editor/android-app/scripts/lib/plurals.mjs`).
pub const LOCALES: [&str; 5] = ["en", "de", "es", "fr", "pl"];

static LOCALE: AtomicU8 = AtomicU8::new(0);

/// Makes `tag` (`pl-PL`, `de`, …) the language rows are worded in; English for one the web has no catalog for. Whether
/// it changed.
pub fn set_locale(tag: &str) -> bool {
    let language = tag.split(['-', '_']).next().unwrap_or("");
    let index = LOCALES
        .iter()
        .position(|locale| locale.eq_ignore_ascii_case(language))
        .unwrap_or(0) as u8;
    LOCALE.swap(index, Ordering::Relaxed) != index
}

fn locale() -> usize {
    #[cfg(test)]
    if let Some(locale) = TEST_LOCALE.with(std::cell::Cell::get) {
        return locale;
    }
    usize::from(LOCALE.load(Ordering::Relaxed)).min(LOCALES.len() - 1)
}

#[cfg(test)]
thread_local! {
    /// A test's own language, so tests that read another one never race the English ones beside them.
    static TEST_LOCALE: std::cell::Cell<Option<usize>> = const { std::cell::Cell::new(None) };
}

/// What stands between a number's whole part and its decimals.
pub fn decimal_point() -> &'static str {
    if locale() == 0 { "." } else { "," }
}

/// Runs `body` with rows worded in `tag`, on this thread only.
#[cfg(test)]
pub fn in_locale<T>(tag: &str, body: impl FnOnce() -> T) -> T {
    let index = LOCALES.iter().position(|locale| *locale == tag);
    TEST_LOCALE.with(|cell| cell.set(index));
    let result = body();
    TEST_LOCALE.with(|cell| cell.set(None));
    result
}

/// Which of a plural's `forms` a count takes in `locale`: vue-i18n's own default and the rules the web adds for Polish
/// and French (`_editor/ui/src/i18n/i18n.ts`, `pluralRules`), so a count reads the same here as on the web.
pub fn form(locale: usize, count: i64, forms: usize) -> usize {
    let count = count.unsigned_abs();
    let picked = match LOCALES.get(locale).copied() {
        Some("pl") => {
            if count == 1 {
                0
            } else if forms < 3 {
                1
            } else {
                let (tens, hundreds) = (count % 10, count % 100);
                if (2..=4).contains(&tens) && !(12..=14).contains(&hundreds) {
                    1
                } else {
                    2
                }
            }
        }
        Some("fr") => usize::from(count > 1),
        _ if forms == 2 => usize::from(count != 1),
        _ => count.min(2) as usize,
    };
    picked.min(forms.saturating_sub(1))
}

/// A placeholder's value: words, a number written in plain digits, or something written straight into the row (a span
/// of time, a clock) so it needs no string of its own.
#[derive(Clone, Copy)]
pub enum Arg<'a> {
    S(&'a str),
    N(i64),
    W(&'a dyn Fn(&mut Builder)),
}

impl Builder {
    /// `word` in the reader's language, its placeholders filled from `args`; `count` picks a plural's form.
    pub fn word(&mut self, word: &Word, count: Option<i64>, args: &[(&str, Arg)]) {
        let held = word.0[locale()];
        let forms = if held.is_empty() { word.0[0] } else { held };
        let at = count.map_or(0, |count| form(locale(), count, forms.len()));
        let Some(pieces) = forms.get(at).or_else(|| forms.first()) else {
            return;
        };
        for piece in pieces.iter() {
            match piece {
                Piece::T(text) => self.push(text),
                Piece::N(name) => match args.iter().find(|(named, _)| named == name) {
                    Some((_, Arg::S(text))) => self.push(text),
                    Some((_, Arg::N(number))) => self.number(*number),
                    Some((_, Arg::W(write))) => write(self),
                    None => {}
                },
            }
        }
    }

    /// `word`, which takes no count.
    pub fn say(&mut self, word: &Word, args: &[(&str, Arg)]) {
        self.word(word, None, args);
    }

    /// `word`, which takes nothing, in a tone.
    pub fn styled_say(&mut self, word: &Word, tone: i32) {
        let start = self.utf16();
        self.word(word, None, &[]);
        self.span(start, self.utf16(), super::SPAN_TONE, tone);
    }

    /// `word` for `count`, which it also takes as its `{count}`.
    pub fn count(&mut self, word: &Word, count: i64, args: &[(&str, Arg)]) {
        if args.is_empty() {
            self.word(word, Some(count), &[("count", Arg::N(count))]);
        } else {
            self.word(word, Some(count), args);
        }
    }

    /// `number` in digits, written without a string of its own.
    pub fn number(&mut self, number: i64) {
        let mut digits = [0u8; 20];
        let mut at = digits.len();
        let mut left = number.unsigned_abs();
        loop {
            at -= 1;
            digits[at] = b'0' + (left % 10) as u8;
            left /= 10;
            if left == 0 {
                break;
            }
        }
        if number < 0 {
            self.push("-");
        }
        // Only ASCII digits were written.
        self.push(std::str::from_utf8(&digits[at..]).unwrap_or("0"));
    }
}

/// `word` as a string of its own, for the few places that measure or cut it.
pub fn said(word: &Word, count: Option<i64>, args: &[(&str, Arg)]) -> String {
    let mut builder = Builder::default();
    builder.word(word, count, args);
    builder.finish().text
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_a_plural_form_by_the_webs_own_rules() {
        let pl = LOCALES.iter().position(|locale| *locale == "pl").unwrap();
        let picks: Vec<usize> = [1, 2, 4, 5, 12, 22, 25, 112]
            .iter()
            .map(|count| form(pl, *count, 3))
            .collect();
        assert_eq!(picks, [0, 1, 1, 2, 2, 1, 2, 2]);
        let fr = LOCALES.iter().position(|locale| *locale == "fr").unwrap();
        assert_eq!(form(fr, 0, 2), 0, "French says nought in the singular");
        assert_eq!(form(0, 0, 2), 1);
        assert_eq!(form(0, 1, 2), 0);
    }

    #[test]
    fn fills_placeholders_in_the_chosen_language_and_falls_back_to_english() {
        const WORD: Word = Word([
            &[
                &[Piece::N("count"), Piece::T(" match")],
                &[Piece::N("count"), Piece::T(" matches")],
            ],
            &[&[Piece::N("count"), Piece::T(" Treffer")]],
            &[],
            &[],
            &[],
        ]);
        in_locale("de", || {
            assert_eq!(said(&WORD, Some(3), &[("count", Arg::N(3))]), "3 Treffer")
        });
        in_locale("es", || {
            assert_eq!(said(&WORD, Some(1), &[("count", Arg::N(1))]), "1 match")
        });
    }
}
