//! WHAT WEBVIEW2 SAYS OF A DOWNLOAD, and what is made of one it says no more of. Apart from the engine's own calls
//! (webview2.rs), so that it is tested where there is none. Pure.

use super::{is_one, State};
use std::path::Path;

/// How many looks in a row find nothing new of a file that is there and whole, before it is taken for that. The virus
/// scanner has it for the first of them.
const WHOLE_AFTER: u32 = 15;

/// And of one that has all it is to have and never gets its name: what the engine kept back and asks nobody about.
const HELD_AFTER: u32 = 150;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Told {
    pub state: State,
    pub received: u64,
    pub total: Option<u64>,
}

impl Told {
    /// The engine's numbers: below nothing, a size it does not know.
    pub fn new(state: State, received: i64, total: i64) -> Self {
        Told {
            state,
            received: u64::try_from(received).unwrap_or(0),
            total: u64::try_from(total).ok().filter(|total| *total > 0),
        }
    }

    fn has_all(self) -> bool {
        match self.total {
            Some(total) => self.received >= total,
            None => self.received > 0,
        }
    }
}

/// One on its way, as it is looked at again and again: the engine leaves out at times that one has ended (WebView2Feedback
/// 5638 and 5857).
#[derive(Debug, Default)]
pub struct Watched {
    last: Option<Told>,
    same: u32,
}

impl Watched {
    /// It stands so now, with a file of `size` where it goes. How it ended, where that is plain without the engine's word.
    pub fn look(&mut self, told: Told, size: Option<u64>) -> Option<State> {
        self.same = if self.last == Some(told) {
            self.same + 1
        } else {
            0
        };
        self.last = Some(told);
        if !told.has_all() {
            return None;
        }
        // It has another name until it is whole.
        let is_whole = size == Some(told.received);
        match self.same {
            WHOLE_AFTER.. if is_whole => Some(State::Done),
            // How large it was to be is needed for this one: a slow site stands still too.
            HELD_AFTER.. if !is_whole && told.total.is_some() => Some(State::Failed),
            _ => None,
        }
    }
}

/// Whether the person said where it goes, in the engine's own "Save as": anywhere else it means it for `usual`.
pub fn is_picked(to: &Path, usual: &Path) -> bool {
    to.parent().is_some_and(|folder| !is_one(folder, usual))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn going(received: i64, total: i64) -> Told {
        Told::new(State::Going, received, total)
    }

    /// What `looks` in a row at the same make of it, and at which of them.
    fn after(told: Told, size: Option<u64>, looks: u32) -> Option<(u32, State)> {
        let mut watched = Watched::default();
        (0..looks).find_map(|nth| Some((nth, watched.look(told, size)?)))
    }

    #[test]
    fn a_size_the_engine_does_not_know_is_none() {
        assert_eq!(going(5, -1).total, None);
        assert_eq!(going(5, 0).total, None);
        assert_eq!((going(-1, 9).received, going(5, 9).total), (0, Some(9)));
    }

    #[test]
    fn a_whole_file_nobody_says_is_whole_is_taken_for_it_after_a_while() {
        let done = Some((WHOLE_AFTER, State::Done));
        assert_eq!(after(going(40, 40), Some(40), 999), done);
        assert_eq!(after(going(40, -1), Some(40), 999), done);
        // One moving on begins to be counted again.
        let mut watched = Watched::default();
        for received in 0..400 {
            assert_eq!(watched.look(going(received, 400), None), None);
        }
    }

    #[test]
    fn one_that_is_still_to_come_is_waited_for_however_long_it_takes() {
        assert_eq!(after(going(10, 40), None, 9999), None);
        assert_eq!(after(going(10, -1), None, 9999), None);
        assert_eq!(after(going(0, -1), Some(0), 9999), None);
        // Another program's, or what was there before.
        assert_eq!(after(going(10, 40), Some(40), 9999), None);
    }

    #[test]
    fn one_the_engine_keeps_back_has_failed() {
        let failed = Some((HELD_AFTER, State::Failed));
        assert_eq!(after(going(40, 40), None, 999), failed);
    }

    #[test]
    fn a_place_the_person_picked_is_told_from_the_usual_one() {
        let usual = Path::new("/home/a/Downloads");
        assert!(!is_picked(Path::new("/home/a/Downloads/a.pdf"), usual));
        assert!(is_picked(Path::new("/home/a/Desktop/a.pdf"), usual));
        assert!(is_picked(Path::new("/home/a/Downloads/taxes/a.pdf"), usual));
    }
}
