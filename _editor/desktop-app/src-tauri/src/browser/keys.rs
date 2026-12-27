//! The browser's own keys, pressed while a web page has the keyboard. The page is a webview of its own, so the app's page
//! round it never hears them: the engine offers each press here first. Pure.

/// The key of a press, as either engine names it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Key {
    /// A letter, lower case, or a digit.
    Char(char),
    Tab,
    PageUp,
    PageDown,
    Left,
    Right,
    F3,
    F5,
    F6,
    F9,
}

impl Key {
    /// The key Windows and Chromium number `code`, by where it stands on the keyboard and not what it writes.
    #[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
    pub fn of_code(code: u32) -> Option<Key> {
        Some(match code {
            0x09 => Key::Tab,
            0x21 => Key::PageUp,
            0x22 => Key::PageDown,
            0x25 => Key::Left,
            0x27 => Key::Right,
            0x72 => Key::F3,
            0x74 => Key::F5,
            0x75 => Key::F6,
            0x78 => Key::F9,
            0x30..=0x39 | 0x41..=0x5A => Key::Char(char::from_u32(code)?.to_ascii_lowercase()),
            _ => return None,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Held {
    pub ctrl: bool,
    pub shift: bool,
    pub alt: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Chord {
    NewTab,
    NewWindow,
    PrivateWindow,
    CloseTab,
    ReopenTab,
    Address,
    History,
    Downloads,
    Star,
    BookmarksBar,
    Along(isize),
    Nth(u8),
    /// One of the person's sandboxes, by its place in their list.
    Sandbox(u8),
    Back,
    Forward,
    Reload,
    /// Show this site in the dark, or as it was made.
    Dark,
    /// Read this page as a document, or see it as it is (reading.rs).
    Read,
    /// Look for words in this page (find.rs).
    Find,
    /// To the next place they stand at.
    FindNext,
    FindPrevious,
}

/// Whether `key`, pressed for `chord`, is the browser's in a sandbox too, which has uses of its own for the rest: Ctrl+W
/// closes a file there, Ctrl+L clears a terminal, and F5 reloads a page an agent has open. The address bar over it is F6's.
pub fn leaves_a_sandbox(key: Key, chord: Chord) -> bool {
    key == Key::F6
        || matches!(
            chord,
            Chord::NewTab
                | Chord::NewWindow
                | Chord::PrivateWindow
                | Chord::ReopenTab
                | Chord::Along(_)
                | Chord::Nth(_)
                | Chord::Sandbox(_)
        )
}

/// Whether the page has the press that asks for `chord` first, and the browser only what the page leaves: many a site looks
/// for words with a field of its own.
pub fn is_left_over(chord: Chord) -> bool {
    matches!(chord, Chord::Find | Chord::FindNext | Chord::FindPrevious)
}

/// Whether `key`, so held, is such a press.
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
pub fn is_left_by_page(key: Key, held: Held) -> bool {
    chord(key, held).is_some_and(is_left_over)
}

/// What a press asks of the browser, or nothing: then it is the page's.
pub fn chord(key: Key, held: Held) -> Option<Chord> {
    let Held { ctrl, shift, alt } = held;
    Some(match (key, ctrl, shift, alt) {
        (Key::Char('t'), true, false, false) => Chord::NewTab,
        (Key::Char('t'), true, true, false) => Chord::ReopenTab,
        (Key::Char('n'), true, false, false) => Chord::NewWindow,
        (Key::Char('n'), true, true, false) => Chord::PrivateWindow,
        (Key::Char('w'), true, false, false) => Chord::CloseTab,
        (Key::Char('l'), true, false, false)
        | (Key::Char('d'), false, false, true)
        | (Key::F6, false, false, false) => Chord::Address,
        (Key::Char('h'), true, false, false) => Chord::History,
        (Key::Char('j'), true, false, false) => Chord::Downloads,
        (Key::Char('d'), true, false, false) => Chord::Star,
        (Key::Char('b'), true, true, false) => Chord::BookmarksBar,
        (Key::Char('d'), false, true, true) => Chord::Dark,
        (Key::F9, false, false, false) => Chord::Read,
        (Key::Char('f'), true, false, false) => Chord::Find,
        (Key::Char('g'), true, false, false) | (Key::F3, false, false, false) => Chord::FindNext,
        (Key::Char('g'), true, true, false) | (Key::F3, false, true, false) => Chord::FindPrevious,
        (Key::Tab | Key::PageDown, true, false, false) => Chord::Along(1),
        (Key::Tab, true, true, false) | (Key::PageUp, true, false, false) => Chord::Along(-1),
        (Key::Char(digit @ '1'..='9'), true, false, false) => Chord::Nth(digit as u8 - b'0'),
        (Key::Char(digit @ '1'..='9'), false, false, true) => Chord::Sandbox(digit as u8 - b'0'),
        (Key::Left, false, false, true) => Chord::Back,
        (Key::Right, false, false, true) => Chord::Forward,
        (Key::Char('r'), true, _, false) | (Key::F5, _, _, false) => Chord::Reload,
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const CTRL: Held = Held {
        ctrl: true,
        shift: false,
        alt: false,
    };
    const CTRL_SHIFT: Held = Held {
        ctrl: true,
        shift: true,
        alt: false,
    };
    const ALT: Held = Held {
        ctrl: false,
        shift: false,
        alt: true,
    };

    #[test]
    fn the_browsers_keys_are_taken_from_the_page() {
        assert_eq!(chord(Key::Char('t'), CTRL), Some(Chord::NewTab));
        assert_eq!(chord(Key::Char('t'), CTRL_SHIFT), Some(Chord::ReopenTab));
        assert_eq!(
            chord(Key::Char('n'), CTRL_SHIFT),
            Some(Chord::PrivateWindow)
        );
        assert_eq!(chord(Key::Tab, CTRL_SHIFT), Some(Chord::Along(-1)));
        assert_eq!(chord(Key::Char('9'), CTRL), Some(Chord::Nth(9)));
        assert_eq!(chord(Key::Char('d'), ALT), Some(Chord::Address));
        assert_eq!(chord(Key::Char('d'), CTRL), Some(Chord::Star));
        assert_eq!(chord(Key::Char('h'), CTRL), Some(Chord::History));
        assert_eq!(chord(Key::Char('j'), CTRL), Some(Chord::Downloads));
        assert_eq!(chord(Key::Char('b'), CTRL_SHIFT), Some(Chord::BookmarksBar));
        assert_eq!(chord(Key::F5, Held::default()), Some(Chord::Reload));
        let f9 = Key::of_code(0x78).and_then(|key| chord(key, Held::default()));
        assert_eq!(f9, Some(Chord::Read));
        assert_eq!(chord(Key::Char('2'), ALT), Some(Chord::Sandbox(2)));
        let alt_shift = Held { shift: true, ..ALT };
        assert_eq!(chord(Key::Char('d'), alt_shift), Some(Chord::Dark));
    }

    #[test]
    fn a_page_has_the_keys_that_look_for_words_before_the_browser_does() {
        let shift = Held {
            shift: true,
            ..Held::default()
        };
        for (key, held, asks) in [
            (Key::Char('f'), CTRL, Chord::Find),
            (Key::F3, Held::default(), Chord::FindNext),
            (Key::F3, shift, Chord::FindPrevious),
            (Key::Char('g'), CTRL, Chord::FindNext),
            (Key::Char('g'), CTRL_SHIFT, Chord::FindPrevious),
        ] {
            assert_eq!(chord(key, held), Some(asks), "{key:?}");
            assert!(is_left_over(asks), "{key:?}");
            // It has a search of its own.
            assert!(!leaves_a_sandbox(key, asks), "{key:?}");
        }
        assert!(!is_left_over(Chord::CloseTab));
    }

    #[test]
    fn a_sandbox_keeps_every_key_but_those_that_leave_it() {
        for (key, held) in [
            (Key::Char('t'), CTRL),
            (Key::Char('t'), CTRL_SHIFT),
            (Key::Char('n'), CTRL),
            (Key::Tab, CTRL),
            (Key::Char('1'), CTRL),
            (Key::Char('1'), ALT),
            (Key::F6, Held::default()),
        ] {
            let chord = chord(key, held).unwrap();
            assert!(leaves_a_sandbox(key, chord), "{key:?}");
        }
        for (key, held) in [
            (Key::Char('w'), CTRL),
            (Key::Char('l'), CTRL),
            (Key::Char('r'), CTRL),
            (Key::Char('h'), CTRL),
            (Key::Left, ALT),
            (Key::F5, Held::default()),
        ] {
            let chord = chord(key, held).unwrap();
            assert!(!leaves_a_sandbox(key, chord), "{key:?}");
        }
    }

    /// Typing, a page's own shortcuts, and AltGr (Ctrl+Alt on Windows, how Polish types ł and ą) stay the page's.
    #[test]
    fn everything_else_is_the_pages() {
        for held in [
            Held::default(),
            Held {
                shift: true,
                ..Held::default()
            },
            Held {
                ctrl: true,
                shift: false,
                alt: true,
            },
        ] {
            for key in [
                Key::Char('t'),
                Key::Char('l'),
                Key::Char('w'),
                Key::Char('1'),
            ] {
                assert_eq!(chord(key, held), None, "{key:?} {held:?}");
            }
        }
        for key in ['c', 'v', 'k', 's', 'b', '0'] {
            assert_eq!(chord(Key::Char(key), CTRL), None, "{key}");
        }
    }
}
