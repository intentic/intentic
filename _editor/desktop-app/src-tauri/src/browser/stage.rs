//! WHICH OF A HOST'S PAGES IS ON SCREEN, and over which part of the host. A page drawn before it has anything to show is a
//! white flash, and one hidden before the next is there is a blank one, so a page comes up see-through, is asked to draw,
//! and takes the place of the one before it only once it has. Pure: browser.rs does what this decides.

use serde::Deserialize;

/// The rectangle a host leaves for the page in front, in its own CSS pixels, of which its page is `viewport` wide and
/// `tall` high. An engine may draw a CSS pixel larger than one of the window's (WebKitGTK follows the desktop's font
/// size), so a place is taken by how much of the host it is ([`Place::over`]).
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
pub struct Place {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub viewport: f64,
    #[serde(default)]
    pub tall: f64,
}

/// A part of the host that something of its own lies over the page in: the page is cut out there, and what is under it
/// (a menu, a card, the address bar's list) seen through, while the rest of the page goes on as it was.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
pub struct Cut {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    /// How round its corners are.
    #[serde(default)]
    pub round: f64,
}

fn scale_of(width: f64, viewport: f64) -> f64 {
    if viewport > 0.0 && width > 0.0 {
        width / viewport
    } else {
        1.0
    }
}

impl Place {
    /// The place in the pixels of a host drawn `width` of them wide, on whole ones, its edges rounded rather than its size
    /// so two neighbours never leave a line between them.
    pub fn over(self, width: f64) -> Self {
        let scale = scale_of(width, self.viewport);
        let (x, y) = ((self.x * scale).round(), (self.y * scale).round());
        Place {
            x,
            y,
            width: ((self.x + self.width) * scale).round() - x,
            height: ((self.y + self.height) * scale).round() - y,
            viewport: width,
            tall: self.tall * scale,
        }
    }

    /// The place once the host is `width` by `height` of its own pixels, its four margins as they were: where the page goes
    /// before the host has laid itself out again and said so.
    #[cfg_attr(not(windows), allow(dead_code))]
    pub fn resized(self, width: f64, height: f64) -> Self {
        if self.viewport <= 0.0 || self.tall <= 0.0 {
            return self;
        }
        Place {
            width: (self.width + width - self.viewport).max(1.0),
            height: (self.height + height - self.tall).max(1.0),
            viewport: width,
            tall: height,
            ..self
        }
    }
}

impl Cut {
    /// The cut in the pixels of a page laid at `place` of a host drawn `width` wide, from that page's own corner.
    pub fn over(self, place: Place, width: f64) -> Self {
        let scale = scale_of(width, place.viewport);
        let page = place.over(width);
        let (x, y) = ((self.x * scale).round(), (self.y * scale).round());
        Cut {
            x: x - page.x,
            y: y - page.y,
            width: ((self.x + self.width) * scale).round() - x,
            height: ((self.y + self.height) * scale).round() - y,
            round: self.round * scale,
        }
    }
}

/// What the tab in front has to show.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Front {
    Page(u32),
    /// The host draws it: a new tab.
    New,
    /// Nothing: a crashed page, no tab, or a host that is itself out of sight.
    Nothing,
}

/// What is to be done to the pages. Every page but `lay`'s and `keep` is hidden.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Plan {
    /// The page to lay in the host's rectangle, and whether it is seen there yet.
    pub lay: Option<(u32, bool)>,
    /// It comes up now: it is to be asked for a picture of itself, and to be given up on after a moment.
    pub ask: bool,
    /// The page that stays where it is meanwhile.
    pub keep: Option<u32>,
    /// Closed tabs whose pages are no longer looked at.
    pub close: Vec<u32>,
}

#[derive(Debug, Default)]
pub struct Stage {
    /// The rectangle, as the host said last.
    place: Option<Place>,
    cuts: Vec<Cut>,
    /// The host draws there itself: a new tab, the history, a page of its own over the web's.
    own: bool,
    shown: Option<u32>,
    /// What the host was told of `shown` last.
    told: Option<u32>,
    coming: Option<u32>,
    /// Closed while on screen.
    leaving: Vec<u32>,
}

impl Stage {
    pub fn place(&self) -> Option<Place> {
        self.place
    }

    pub fn cuts(&self) -> &[Cut] {
        &self.cuts
    }

    /// The host left this rectangle, or draws there itself. Said while tab `of` was in front, which `active` may no longer be:
    /// a word about a tab left behind says nothing of this one. Whether anything changed.
    pub fn said(
        &mut self,
        place: Option<Place>,
        cuts: Vec<Cut>,
        of: Option<u32>,
        active: Option<u32>,
    ) -> bool {
        let own = place.is_none();
        if own && of.is_some() && of != active {
            return false;
        }
        let before = (self.place, std::mem::take(&mut self.cuts), self.own);
        self.place = place.or(self.place);
        self.cuts = cuts;
        self.own = own;
        before != (self.place, self.cuts.clone(), self.own)
    }

    /// The host's window is another size; whether a page of its is laid by it.
    #[cfg_attr(not(windows), allow(dead_code))]
    pub fn resized(&mut self, width: f64, height: f64) -> bool {
        let Some(place) = self.place else {
            return false;
        };
        let now = place.resized(width, height);
        self.place = Some(now);
        now != place && self.shown.is_some()
    }

    /// Another tab was brought to the front: whatever the host drew in the last one's place is not in this one's.
    pub fn turned(&mut self) {
        self.own = false;
    }

    /// Tab `id` was closed; its page goes once another stands in its place.
    pub fn closed(&mut self, id: u32) {
        self.leaving.push(id);
    }

    /// Page `id` went to another window, and stands in this one no longer.
    pub fn left(&mut self, id: u32) {
        self.shown = self.shown.filter(|shown| *shown != id);
        self.coming = self.coming.filter(|coming| *coming != id);
    }

    /// Page `id` comes from another window with what it shows drawn: it is on screen from its first moment here, in the
    /// place of what was, which a page that is closing leaves with it.
    pub fn arrived(&mut self, id: u32) {
        (self.shown, self.coming, self.own) = (Some(id), None, false);
    }

    pub fn next(&mut self, front: Front) -> Plan {
        let plan = match front {
            Front::Page(id) if self.place.is_some() && !self.own => {
                if self.shown == Some(id) {
                    self.coming = None;
                    Plan {
                        lay: Some((id, true)),
                        ..Plan::default()
                    }
                } else {
                    Plan {
                        lay: Some((id, false)),
                        ask: self.coming.replace(id) != Some(id),
                        keep: self.shown,
                        ..Plan::default()
                    }
                }
            }
            // The page before it stands until the host has drawn the new tab under it, and says so.
            Front::New if !self.own && self.shown.is_some() => {
                self.coming = None;
                Plan {
                    keep: self.shown,
                    ..Plan::default()
                }
            }
            Front::Page(_) | Front::New | Front::Nothing => {
                (self.shown, self.coming) = (None, None);
                Plan::default()
            }
        };
        let (stay, close) = std::mem::take(&mut self.leaving)
            .into_iter()
            .partition(|id| plan.keep == Some(*id));
        self.leaving = stay;
        Plan { close, ..plan }
    }

    /// Page `id` has drawn itself: whether it is the one waited for, which is on screen from now on.
    pub fn drew(&mut self, id: u32) -> bool {
        let waited = self.coming == Some(id);
        if waited {
            (self.shown, self.coming) = (Some(id), None);
        }
        waited
    }

    /// Page `id` has nothing to show for a moment now: whether the one before it is to go without it.
    pub fn late(&mut self, id: u32) -> bool {
        self.coming == Some(id) && self.shown.take().is_some()
    }

    /// The page on screen: what the host drew in its place is not to be seen any more.
    pub fn shown(&self) -> Option<u32> {
        self.shown
    }

    /// Whether another page is on screen, or none, since this was asked last.
    pub fn turned_over(&mut self) -> bool {
        std::mem::replace(&mut self.told, self.shown) != self.shown
    }

    pub fn shows(&self, id: u32) -> bool {
        self.shown == Some(id)
    }

    pub fn waits_for(&self, id: u32) -> bool {
        self.coming == Some(id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PLACE: Place = Place {
        x: 0.0,
        y: 83.0,
        width: 1344.0,
        height: 781.0,
        viewport: 1344.0,
        tall: 864.0,
    };

    fn stage() -> Stage {
        let mut stage = Stage::default();
        stage.said(Some(PLACE), Vec::new(), Some(1), Some(1));
        stage
    }

    #[test]
    fn a_page_from_another_window_is_on_screen_at_once_and_leaves_without_a_trace() {
        let mut here = stage();
        up(&mut here, 1);
        here.left(1);
        assert_eq!(here.shown(), None);
        assert_eq!(here.next(Front::Page(2)).keep, None);
        let mut there = stage();
        there.arrived(1);
        let plan = there.next(Front::Page(1));
        assert_eq!((plan.lay, plan.ask), (Some((1, true)), false));
    }

    fn up(stage: &mut Stage, id: u32) {
        assert!(stage.next(Front::Page(id)).ask);
        assert!(stage.drew(id));
        assert_eq!(stage.next(Front::Page(id)).lay, Some((id, true)));
    }

    #[test]
    fn a_place_covers_the_same_part_of_a_host_whatever_its_pixels() {
        // WebKitGTK at a desktop font size of 100 dpi: 1400 of the window's pixels show 1344 of the page's.
        let over = PLACE.over(1400.0);
        assert_eq!(
            (over.x, over.y, over.width, over.y + over.height),
            (0.0, 86.0, 1400.0, 900.0)
        );
        assert_eq!(PLACE.over(1344.0), PLACE);
        // A host with no size yet is taken at its word.
        assert_eq!(
            (PLACE.over(0.0).width, PLACE.over(0.0).height),
            (1344.0, 781.0)
        );
    }

    #[test]
    fn a_cut_is_counted_from_the_pages_own_corner() {
        let menu = Cut {
            x: 1100.0,
            y: 80.0,
            width: 240.0,
            height: 300.0,
            round: 8.0,
        };
        let cut = menu.over(PLACE, 1344.0);
        assert_eq!(
            (cut.x, cut.y, cut.width, cut.height),
            (1100.0, -3.0, 240.0, 300.0)
        );
        assert_eq!(menu.over(PLACE, 2688.0).round, 16.0);
    }

    #[test]
    fn a_resized_host_keeps_its_margins() {
        let now = PLACE.resized(1000.0, 600.0);
        assert_eq!(
            (now.x, now.y, now.width, now.height),
            (0.0, 83.0, 1000.0, 517.0)
        );
        // A host that never said how tall it is has the page where it was.
        let old = Place { tall: 0.0, ..PLACE };
        assert_eq!(old.resized(1000.0, 600.0), old);
    }

    #[test]
    fn a_page_takes_the_place_of_another_only_once_it_has_drawn() {
        let mut stage = stage();
        up(&mut stage, 1);
        stage.turned();
        let plan = stage.next(Front::Page(2));
        assert_eq!(
            (plan.lay, plan.ask, plan.keep),
            (Some((2, false)), true, Some(1))
        );
        // Drawn again while it comes, it is asked for no second picture.
        assert!(!stage.next(Front::Page(2)).ask);
        assert!(stage.drew(2));
        let plan = stage.next(Front::Page(2));
        assert_eq!((plan.lay, plan.keep), (Some((2, true)), None));
    }

    #[test]
    fn a_host_is_told_once_of_each_page_that_comes_on_screen_and_goes() {
        let mut stage = stage();
        assert!(!stage.turned_over());
        up(&mut stage, 1);
        assert!(stage.turned_over());
        assert!(!stage.turned_over());
        // The next one is on its way: the one before it is still there to see.
        stage.next(Front::Page(2));
        assert_eq!(stage.shown(), Some(1));
        assert!(!stage.turned_over());
        assert!(stage.late(2));
        assert!(stage.turned_over());
        assert_eq!(stage.shown(), None);
    }

    #[test]
    fn a_slow_page_does_not_keep_the_last_one_up() {
        let mut stage = stage();
        up(&mut stage, 1);
        stage.next(Front::Page(2));
        assert!(stage.late(2));
        assert_eq!(stage.next(Front::Page(2)).keep, None);
        assert!(!stage.late(2));
        assert!(stage.drew(2));
    }

    #[test]
    fn a_page_left_before_it_drew_never_comes_up() {
        let mut stage = stage();
        up(&mut stage, 1);
        stage.next(Front::Page(2));
        stage.next(Front::Page(1));
        assert!(!stage.drew(2));
        assert_eq!(stage.next(Front::Page(1)).lay, Some((1, true)));
    }

    #[test]
    fn a_new_tab_is_drawn_before_the_page_over_it_goes() {
        let mut stage = stage();
        up(&mut stage, 1);
        stage.turned();
        assert_eq!(stage.next(Front::New).keep, Some(1));
        assert!(stage.said(None, Vec::new(), Some(2), Some(2)));
        assert_eq!(stage.next(Front::New), Plan::default());
        // The next page needs no word from the host to come up.
        stage.turned();
        assert!(stage.next(Front::Page(1)).ask);
    }

    #[test]
    fn a_word_about_a_tab_left_behind_hides_nothing() {
        let mut stage = stage();
        up(&mut stage, 1);
        assert!(!stage.said(None, Vec::new(), Some(2), Some(1)));
        assert_eq!(stage.next(Front::Page(1)).lay, Some((1, true)));
    }

    #[test]
    fn a_closed_tabs_page_goes_when_the_next_one_is_there() {
        let mut stage = stage();
        up(&mut stage, 1);
        stage.closed(1);
        stage.turned();
        let plan = stage.next(Front::Page(2));
        assert_eq!((plan.keep, plan.close), (Some(1), vec![]));
        stage.drew(2);
        assert_eq!(stage.next(Front::Page(2)).close, vec![1]);
        // One that was behind goes at once.
        stage.closed(3);
        assert_eq!(stage.next(Front::Page(2)).close, vec![3]);
    }
}
