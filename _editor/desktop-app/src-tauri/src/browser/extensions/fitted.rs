//! HOW LARGE AN EXTENSION'S PANEL IS DRAWN, which its page is asked again after every change. A page laid out by the room it
//! has may want less in the larger size and more in the smaller, and would go between the two for as long as it is open:
//! such a one is left in the larger. Pure.

use std::time::Duration;

/// Its width and height.
pub type Size = (f64, f64);

/// What a page asks for this soon after it was given another size, it asks for because it was.
const AT_ONCE: Duration = Duration::from_millis(150);

/// How many times in a row it goes straight back before it is held: once or twice is a page still loading.
const SWINGS: u32 = 3;

#[derive(Debug, Default)]
pub struct Fitted {
    pub now: Size,
    before: Size,
    swings: u32,
    /// The size it is held from going back to, until it asks for one that is neither.
    pub not: Option<Size>,
}

impl Fitted {
    /// The page asks for `size`, `since` it was given the one it has: the size it is given now, if that is another.
    pub fn asks(&mut self, size: Size, since: Duration) -> Option<Size> {
        if size == self.before && since < AT_ONCE {
            self.swings += 1;
        } else {
            (self.swings, self.not) = (0, None);
        }
        if self.swings >= SWINGS {
            if size.0 * size.1 < self.now.0 * self.now.1 {
                self.not = Some(size);
                return None;
            }
            self.not = Some(self.now);
        }
        self.before = std::mem::replace(&mut self.now, size);
        Some(size)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SOON: Duration = Duration::from_millis(8);
    const LATER: Duration = Duration::from_secs(1);

    #[test]
    fn a_page_that_goes_between_two_sizes_is_left_in_the_larger() {
        // The engine's own page for an address it blocks, as it was measured.
        for first in [345.0, 360.0] {
            let mut fitted = Fitted::default();
            let mut given = 0;
            let mut height = first;
            while fitted.not.is_none() && given < 100 {
                given += u32::from(fitted.asks((800.0, height), SOON).is_some());
                height = 705.0 - height;
            }
            assert!(given < 8, "{given}");
            assert_eq!(fitted.now, (800.0, 360.0));
            assert_eq!(fitted.not, Some((800.0, 345.0)));
            // Another size is still another size.
            assert_eq!(fitted.asks((800.0, 500.0), SOON), Some((800.0, 500.0)));
            assert_eq!(fitted.not, None);
        }
    }

    #[test]
    fn what_a_person_opens_and_closes_in_it_is_followed_for_ever() {
        let mut fitted = Fitted::default();
        for _ in 0..20 {
            for size in [(340.0, 280.0), (340.0, 470.0)] {
                assert_eq!(fitted.asks(size, LATER), Some(size));
            }
        }
        assert_eq!(fitted.not, None);
    }

    #[test]
    fn a_page_still_loading_ends_at_what_it_asked_for_last() {
        let mut fitted = Fitted::default();
        for size in [(64.0, 48.0), (600.0, 600.0), (64.0, 48.0), (375.0, 600.0)] {
            assert_eq!(fitted.asks(size, SOON), Some(size));
        }
    }
}
