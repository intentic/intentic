//! WHICH OF A HOST'S PAGES ARE ON SCREEN, and over which part of the host: the one in front, or the two or three that stand
//! side by side there, each in a pane of its own. A page drawn before it has anything to show is a white flash, and one hidden
//! before the next is there is a blank one, so a page comes up see-through, is asked to draw, and takes the place of what was
//! there only once it has. Pure: browser.rs does what this decides.

use serde::Deserialize;

/// The room between two panes, in the host's CSS pixels, where the web draws what divides them (its splitPanes.ts).
const GAP: f64 = 8.0;

/// The rectangle a host leaves for what is in front, in its own CSS pixels, of which its page is `viewport` wide and
/// `tall` high. An engine may draw a CSS pixel larger than one of the window's (WebKitGTK follows the desktop's font
/// size), so a place is taken by how much of the host it is ([`Place::over`]).
#[derive(Debug, Clone, Copy, Default, PartialEq, Deserialize)]
pub struct Place {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub viewport: f64,
    #[serde(default)]
    pub tall: f64,
    /// How high the bar over it is, and whether that was away as the host said this (fold.rs). None of one that is out for now:
    /// it has its room, whether it is away or there by then.
    #[serde(default)]
    pub bar: f64,
    #[serde(default)]
    pub folded: bool,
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

/// Where on the host's page the person's assistant is (room.rs), which is no tab's: on the desktop, or `over` whatever is in
/// front.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
pub struct RoomPlace {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    #[serde(default)]
    over: bool,
}

impl RoomPlace {
    pub fn is_any(&self) -> bool {
        self.width >= 1.0 && self.height >= 1.0
    }

    /// The same on a host as `place` says it is.
    fn on(self, place: Place) -> Place {
        Place {
            x: self.x,
            y: self.y,
            width: self.width,
            height: self.height,
            ..place
        }
    }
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
            bar: self.bar * scale,
            folded: self.folded,
        }
    }

    /// The same with the bar over it away, or there, whichever it was as the host said this: the host is about to have it so.
    fn folds(self, folded: bool) -> Self {
        let more = match (self.folded, folded) {
            (false, true) => self.bar,
            (true, false) => -self.bar,
            _ => 0.0,
        };
        Place {
            y: self.y - more,
            height: (self.height + more).max(1.0),
            folded,
            ..self
        }
    }

    /// What is left of it under a row `high` that the host draws at its top.
    fn under(self, high: f64) -> Self {
        let high = high.clamp(0.0, (self.height - 1.0).max(0.0));
        Place {
            y: self.y + high,
            height: self.height - high,
            ..self
        }
    }

    /// The panes it is shared out in, left to right, by the part each has of the width.
    pub fn panes(self, shares: &[f64]) -> Vec<Place> {
        let all: f64 = shares.iter().sum();
        let gaps = GAP * shares.len().saturating_sub(1) as f64;
        let room = (self.width - gaps).max(0.0);
        let mut x = self.x;
        let panes = shares.iter().map(|share| {
            let width = room * share / all;
            let pane = Place { x, width, ..self };
            x += width + GAP;
            pane
        });
        panes.collect()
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

/// What a tab in front has to show.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Front {
    Page,
    /// A window of another program's, which the screen puts there (programs.rs).
    Program,
    /// The host draws it: a new tab.
    New,
    /// Nothing: a crashed page, or a host that is itself out of sight.
    Nothing,
}

/// A page where it is to be laid, and whether it is seen there yet.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Laid {
    pub page: u32,
    pub place: Place,
    pub seen: bool,
    /// Over what the host draws as well.
    pub over: bool,
}

/// What is to be done to the pages. Every page but the `laid` and the `keep` is hidden.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Plan {
    pub laid: Vec<Laid>,
    /// They come up now: each is to be asked for a picture of itself, and to be given up on after a moment.
    pub ask: Vec<u32>,
    /// The pages that stay where they are meanwhile.
    pub keep: Vec<u32>,
    /// The host is to say that it drew a new tab under them.
    pub waits: bool,
    /// The tabs a window stands in, and where.
    pub programs: Vec<(u32, Place)>,
    /// Those the host has a picture of that window in, for now.
    pub pictured: Vec<(u32, Place)>,
    /// Closed tabs whose pages are no longer looked at.
    pub close: Vec<u32>,
}

/// The place of one tab in front.
#[derive(Debug, Clone, Copy, Default)]
struct Pane {
    tab: u32,
    /// The host draws there itself: a new tab, the history, a page of its own over the web's.
    own: bool,
    /// How high a row the host draws over its page.
    row: f64,
    /// Its page is on screen.
    shown: bool,
    /// Its page was asked to draw.
    coming: bool,
}

/// The page the person's assistant is in, and where the host has room for it.
#[derive(Debug, Clone, Copy, Default)]
struct Room {
    page: Option<u32>,
    /// It has something to show, and says so itself.
    ready: bool,
    at: Option<RoomPlace>,
    /// As a [`Pane`]'s.
    shown: bool,
    coming: bool,
}

#[derive(Debug, Default)]
pub struct Stage {
    /// The rectangle, as the host said last.
    place: Option<Place>,
    /// The bar over what is in front is away.
    folded: bool,
    cuts: Vec<Cut>,
    /// Where something of the host's hangs over a program's window, which nothing is cut out of.
    hanging: Vec<Cut>,
    /// The host draws over all of it.
    over: bool,
    panes: Vec<Pane>,
    /// The pages of the tabs that were in front before, until these are drawn.
    stays: Vec<u32>,
    room: Room,
    /// What the host was told is on screen last.
    told: Vec<u32>,
    /// Closed while on screen.
    leaving: Vec<u32>,
}

impl Stage {
    /// Where what is in front goes.
    pub fn place(&self) -> Option<Place> {
        self.place.map(|place| place.folds(self.folded))
    }

    /// The place of tab `id`, whoever draws there, where these `panes` are in front, each with its part of the width.
    pub fn pane_of(&self, id: u32, panes: &[(u32, f64)]) -> Option<Place> {
        let at = panes.iter().position(|(tab, _)| *tab == id)?;
        let shares: Vec<f64> = panes.iter().map(|(_, share)| *share).collect();
        self.place()?.panes(&shares).get(at).copied()
    }

    /// Something of the host's hangs here over the programs' windows in front, or nothing does. Whether that is news.
    pub fn hangs(&mut self, hanging: Vec<Cut>) -> bool {
        let before = std::mem::replace(&mut self.hanging, hanging);
        before != self.hanging
    }

    pub fn hanging(&self) -> &[Cut] {
        &self.hanging
    }

    /// Whether the bar over what is in front is away (fold.rs), which a page that comes up is laid by at once: the host says
    /// its place anew only once it has drawn itself so.
    pub fn folds(&mut self, folded: bool) {
        self.folded = folded;
    }

    pub fn cuts(&self) -> &[Cut] {
        &self.cuts
    }

    /// These are the tabs in front now, left to right. One that was there already is as it was, wherever it stood; what the
    /// others showed stays until all of these are drawn.
    fn stand(&mut self, front: &[u32]) {
        if self.panes.iter().map(|pane| &pane.tab).eq(front) {
            return;
        }
        let old = std::mem::take(&mut self.panes);
        self.panes = front
            .iter()
            .map(|id| {
                let was = old.iter().find(|pane| pane.tab == *id).copied();
                was.unwrap_or(Pane {
                    tab: *id,
                    // Come back to before another took its place.
                    shown: self.stays.contains(id),
                    ..Pane::default()
                })
            })
            .collect();
        let shown = old.iter().filter(|pane| pane.shown).map(|pane| pane.tab);
        self.stays.extend(shown);
        self.stays.retain(|page| !front.contains(page));
    }

    fn pane(&mut self, id: u32) -> Option<&mut Pane> {
        self.panes.iter_mut().find(|pane| pane.tab == id)
    }

    /// The host left this rectangle, or draws over all of it, and in those of its panes that are its `own`. Said while the
    /// tabs `of` were in front, which `front` may no longer be: a word about a tab left behind says nothing of another.
    /// `rows` are what it draws over the page of some of them, and how high. Whether anything changed.
    pub fn said(
        &mut self,
        place: Option<Place>,
        cuts: Vec<Cut>,
        of: &[u32],
        own: &[u32],
        rows: &[(u32, f64)],
        front: &[u32],
    ) -> bool {
        let over = place.is_none();
        if over && !of.is_empty() && of != front {
            return false;
        }
        self.stand(front);
        let drawn = |stage: &Self| -> Vec<(bool, f64)> {
            let drawn = stage.panes.iter().map(|pane| (pane.own, pane.row));
            drawn.collect()
        };
        let before = (
            self.place,
            std::mem::take(&mut self.cuts),
            self.over,
            drawn(self),
        );
        self.place = place.or(self.place);
        self.cuts = cuts;
        self.over = over;
        for pane in self.panes.iter_mut().filter(|pane| of.contains(&pane.tab)) {
            pane.own = own.contains(&pane.tab);
            let row = rows.iter().find(|(tab, _)| *tab == pane.tab);
            pane.row = row.map_or(0.0, |(_, high)| *high);
        }
        before != (self.place, self.cuts.clone(), self.over, drawn(self))
    }

    /// The host has room for the assistant here now, or none. Whether that is news.
    pub fn room_at(&mut self, at: Option<RoomPlace>) -> bool {
        std::mem::replace(&mut self.room.at, at) != at
    }

    pub fn has_room(&self) -> bool {
        self.room.at.is_some()
    }

    /// The assistant is in this page from now on, which is `ready` to be seen or not yet, or in none.
    pub fn room_in(&mut self, page: Option<u32>, ready: bool) {
        if self.room.page != page || !ready {
            (self.room.shown, self.room.coming) = (false, false);
        }
        (self.room.page, self.room.ready) = (page, ready);
    }

    /// The host as it was when it said where the assistant is on it, by which that page finds its own part of the picture.
    pub fn room_on(&self) -> Option<Place> {
        Some(self.room.at?.on(self.place?))
    }

    pub fn shows_room(&self) -> bool {
        self.room.shown
    }

    /// The host's window is another size; whether a page of its is laid by it.
    #[cfg_attr(not(windows), allow(dead_code))]
    pub fn resized(&mut self, width: f64, height: f64) -> bool {
        let Some(place) = self.place else {
            return false;
        };
        let now = place.resized(width, height);
        self.place = Some(now);
        now != place && self.panes.iter().any(|pane| pane.shown)
    }

    /// Another tab was brought to the front: whatever the host drew over the last one is not over this one.
    pub fn turned(&mut self) {
        self.over = false;
    }

    /// Tab `id` was closed; its page goes once another stands in its place.
    pub fn closed(&mut self, id: u32) {
        self.leaving.push(id);
    }

    /// Page `id` went to another window, and stands in this one no longer.
    pub fn left(&mut self, id: u32) {
        self.stays.retain(|page| *page != id);
        if let Some(pane) = self.pane(id) {
            (pane.shown, pane.coming) = (false, false);
        }
    }

    /// Page `id`, one of the tabs in `front`, comes from another window with what it shows drawn: it is on screen from its
    /// first moment here, in the place of what was, which a page that is closing leaves with it.
    pub fn arrived(&mut self, id: u32, front: &[u32]) {
        self.stand(front);
        self.stays.clear();
        self.over = false;
        if let Some(pane) = self.pane(id) {
            (pane.shown, pane.coming, pane.own) = (true, false, false);
        }
    }

    /// `front` is what the tabs in front have to show, left to right, each with its part of the width.
    pub fn next(&mut self, front: &[(u32, Front, f64)]) -> Plan {
        let ids: Vec<u32> = front.iter().map(|(id, ..)| *id).collect();
        self.stand(&ids);
        let shares: Vec<f64> = front.iter().map(|(.., share)| *share).collect();
        let places = self.place().filter(|_| !self.over);
        let places = places.map_or_else(Vec::new, |place| place.panes(&shares));
        let mut plan = Plan::default();
        let mut waits = false;
        for (at, (id, front, _)) in front.iter().enumerate() {
            let pane = &mut self.panes[at];
            let place = places.get(at).map(|place| place.under(pane.row));
            match (front, place) {
                (Front::Page, Some(place)) if !pane.own => {
                    if !pane.shown && !std::mem::replace(&mut pane.coming, true) {
                        plan.ask.push(*id);
                    }
                    waits |= !pane.shown;
                    plan.laid.push(Laid {
                        page: *id,
                        place,
                        seen: pane.shown,
                        over: false,
                    });
                    continue;
                }
                (Front::Program, Some(place)) if pane.own => plan.pictured.push((*id, place)),
                (Front::Program, Some(place)) => plan.programs.push((*id, place)),
                // What was there stands until the host has drawn the new tab under it, and says so.
                (Front::New, _) if !pane.own && !self.over => plan.waits = true,
                _ => {}
            }
            (pane.shown, pane.coming) = (false, false);
        }
        waits |= self.lay_room(&mut plan);
        plan.waits &= !self.stays.is_empty();
        if !waits && !plan.waits {
            self.stays.clear();
        }
        plan.keep.clone_from(&self.stays);
        (self.leaving, plan.close) = std::mem::take(&mut self.leaving)
            .into_iter()
            .partition(|id| plan.keep.contains(id));
        plan
    }

    /// The assistant's page, last and so over the others. Until it is ready it lies there unseen, as a page is made by being
    /// drawn. Whether what was in front before is to stay for it: the desktop comes all at once. It goes at once too, with
    /// the frame that has what comes in its place, and not when the host says so a moment later.
    fn lay_room(&mut self, plan: &mut Plan) -> bool {
        let is_left = !plan.programs.is_empty() || plan.laid.iter().any(|laid| laid.seen);
        let at = self
            .room
            .at
            .filter(|at| !self.over && (at.over || !is_left));
        let at = at.zip(self.place);
        let room = &mut self.room;
        let (Some(page), Some((at, place))) = (room.page, at) else {
            (room.shown, room.coming) = (false, false);
            return false;
        };
        if room.ready && !room.shown && !std::mem::replace(&mut room.coming, true) {
            plan.ask.push(page);
        }
        plan.laid.push(Laid {
            page,
            place: at.on(place),
            seen: room.shown,
            over: at.over,
        });
        room.coming && !at.over
    }

    /// Page `id` has drawn itself: whether it is one waited for, which is on screen from now on.
    pub fn drew(&mut self, id: u32) -> bool {
        if self.room.page == Some(id) && self.room.coming {
            (self.room.shown, self.room.coming) = (true, false);
            return true;
        }
        let Some(pane) = self.pane(id).filter(|pane| pane.coming) else {
            return false;
        };
        (pane.shown, pane.coming) = (true, false);
        true
    }

    /// Page `id` has nothing to show for a moment now: whether what was before it is to go without it.
    pub fn late(&mut self, id: u32) -> bool {
        self.waits_for(id) && !std::mem::take(&mut self.stays).is_empty()
    }

    /// The host never said that it drew its new tab: whether what was before that is to go without a word.
    pub fn gives_up(&mut self) -> bool {
        !std::mem::take(&mut self.stays).is_empty()
    }

    /// The pages on screen: what the host drew in their places is not to be seen any more.
    pub fn shown(&self) -> Vec<u32> {
        let shown = self.panes.iter().filter(|pane| pane.shown);
        shown.map(|pane| pane.tab).collect()
    }

    /// Whether other pages are on screen, or none, since this was asked last.
    pub fn turned_over(&mut self) -> bool {
        let mut shown = self.shown();
        shown.extend(self.room.page.filter(|_| self.room.shown));
        std::mem::replace(&mut self.told, shown.clone()) != shown
    }

    pub fn shows(&self, id: u32) -> bool {
        self.panes.iter().any(|pane| pane.tab == id && pane.shown)
    }

    pub fn waits_for(&self, id: u32) -> bool {
        let is_room = self.room.page == Some(id) && self.room.coming;
        is_room || self.panes.iter().any(|pane| pane.tab == id && pane.coming)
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
        bar: 40.0,
        folded: false,
    };

    fn stage() -> Stage {
        let mut stage = Stage::default();
        stage.said(Some(PLACE), Vec::new(), &[1], &[], &[], &[1]);
        stage
    }

    /// The page of tab `id` alone in front.
    fn page(stage: &mut Stage, id: u32) -> Plan {
        stage.next(&[(id, Front::Page, 1.0)])
    }

    fn pages(stage: &mut Stage, ids: &[u32]) -> Plan {
        let front: Vec<_> = ids.iter().map(|id| (*id, Front::Page, 1.0)).collect();
        stage.next(&front)
    }

    /// Which pages are laid, and whether each is seen.
    fn laid(plan: &Plan) -> Vec<(u32, bool)> {
        plan.laid
            .iter()
            .map(|laid| (laid.page, laid.seen))
            .collect()
    }

    fn up(stage: &mut Stage, id: u32) {
        assert_eq!(page(stage, id).ask, [id]);
        assert!(stage.drew(id));
        assert_eq!(laid(&page(stage, id)), [(id, true)]);
    }

    #[test]
    fn a_tab_has_its_pane_whoever_draws_there() {
        let mut stage = stage();
        let split = [(1, 2.0), (2, 1.0)];
        stage.next(&[(1, Front::Program, 2.0), (2, Front::Page, 1.0)]);
        let said = stage.next(&[(1, Front::Program, 2.0), (2, Front::Page, 1.0)]);
        assert_eq!(stage.pane_of(1, &split), Some(said.programs[0].1));
        // The host has a picture there now, and no window stands in it.
        stage.said(Some(PLACE), Vec::new(), &[1, 2], &[1], &[], &[1, 2]);
        let pictured = stage.next(&[(1, Front::Program, 2.0), (2, Front::Page, 1.0)]);
        assert!(pictured.programs.is_empty());
        assert_eq!(pictured.pictured, said.programs);
        assert_eq!(stage.pane_of(1, &split), Some(said.programs[0].1));
        assert_eq!(stage.pane_of(3, &split), None);
    }

    #[test]
    fn a_page_from_another_window_is_on_screen_at_once_and_leaves_without_a_trace() {
        let mut here = stage();
        up(&mut here, 1);
        here.left(1);
        assert!(here.shown().is_empty());
        assert!(page(&mut here, 2).keep.is_empty());
        let mut there = stage();
        there.arrived(1, &[1]);
        let plan = page(&mut there, 1);
        assert_eq!((laid(&plan), plan.ask), (vec![(1, true)], vec![]));
    }

    #[test]
    fn panes_share_a_place_with_room_between_them_and_leave_none_over() {
        let whole = Place {
            x: 10.0,
            width: 1016.0,
            ..PLACE
        };
        let at = |shares: &[f64]| -> Vec<(f64, f64)> {
            let panes = whole.panes(shares);
            panes.iter().map(|pane| (pane.x, pane.width)).collect()
        };
        assert_eq!(at(&[1.0]), [(10.0, 1016.0)]);
        assert_eq!(at(&[1.0, 1.0]), [(10.0, 504.0), (522.0, 504.0)]);
        assert_eq!(
            at(&[2.0, 1.0, 1.0]),
            [(10.0, 500.0), (518.0, 250.0), (776.0, 250.0)]
        );
        let pane = whole.panes(&[1.0, 1.0])[1];
        assert_eq!((pane.y, pane.height, pane.viewport), (83.0, 781.0, 1344.0));
        // Closed up to nothing, a pane is never less than that.
        let slip = Place {
            width: 5.0,
            ..PLACE
        };
        assert!(slip.panes(&[1.0, 1.0]).iter().all(|pane| pane.width == 0.0));
    }

    #[test]
    fn a_page_begins_under_the_row_the_host_draws_over_it_and_its_neighbour_does_not() {
        let mut stage = stage();
        pages(&mut stage, &[1, 2]);
        let mut said =
            |rows: &[(u32, f64)]| stage.said(Some(PLACE), Vec::new(), &[1, 2], &[], rows, &[1, 2]);
        assert!(said(&[(2, 36.0)]));
        assert!(!said(&[(2, 36.0)]));
        let plan = pages(&mut stage, &[1, 2]);
        let at: Vec<_> = plan.laid.iter().map(|laid| laid.place).collect();
        let whole = (PLACE.y, PLACE.height);
        assert_eq!((at[0].y, at[0].height), whole);
        assert_eq!((at[1].y, at[1].height), (whole.0 + 36.0, whole.1 - 36.0));
        // A window lower than its row still has a page.
        stage.said(
            Some(PLACE),
            Vec::new(),
            &[1, 2],
            &[],
            &[(2, 9000.0)],
            &[1, 2],
        );
        assert_eq!(pages(&mut stage, &[1, 2]).laid[1].place.height, 1.0);
        stage.said(Some(PLACE), Vec::new(), &[1, 2], &[], &[], &[1, 2]);
        assert_eq!(pages(&mut stage, &[1, 2]).laid[1].place.y, whole.0);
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
    fn a_page_is_laid_by_whether_the_bar_is_away_before_the_host_is() {
        let mut stage = stage();
        let at = |stage: &mut Stage| {
            let place = page(stage, 1).laid[0].place;
            assert_eq!(stage.place(), Some(place));
            (place.y, place.height)
        };
        let away = (PLACE.y - 40.0, PLACE.height + 40.0);
        stage.folds(true);
        assert_eq!(at(&mut stage), away);
        // The host has drawn itself so, and says where that leaves the page.
        let said = PLACE.folds(true);
        assert_eq!((said.y, said.height, said.folded), (away.0, away.1, true));
        stage.said(Some(said), Vec::new(), &[1], &[], &[], &[1]);
        assert_eq!(at(&mut stage), away);
        stage.folds(false);
        assert_eq!(at(&mut stage), (PLACE.y, PLACE.height));
    }

    #[test]
    fn a_page_takes_the_place_of_another_only_once_it_has_drawn() {
        let mut stage = stage();
        up(&mut stage, 1);
        stage.turned();
        let plan = page(&mut stage, 2);
        assert_eq!(laid(&plan), [(2, false)]);
        assert_eq!((plan.ask, plan.keep), (vec![2], vec![1]));
        // Drawn again while it comes, it is asked for no second picture.
        assert!(page(&mut stage, 2).ask.is_empty());
        assert!(stage.drew(2));
        let plan = page(&mut stage, 2);
        assert_eq!((laid(&plan), plan.keep), (vec![(2, true)], vec![]));
    }

    #[test]
    fn two_pages_side_by_side_come_up_together_and_one_of_them_stays_as_it_was() {
        let mut stage = stage();
        up(&mut stage, 1);
        // Another beside the one that is there, which is laid narrower and never goes.
        let plan = pages(&mut stage, &[1, 2]);
        assert_eq!(laid(&plan), [(1, true), (2, false)]);
        assert_eq!((plan.ask, plan.keep), (vec![2], vec![]));
        assert!(plan.laid[0].place.width < PLACE.width);
        assert!(stage.drew(2));
        assert_eq!(stage.shown(), [1, 2]);
        // They change places, and nothing is asked of either.
        let plan = pages(&mut stage, &[2, 1]);
        assert_eq!(
            (laid(&plan), plan.ask),
            (vec![(2, true), (1, true)], vec![])
        );
        // Away from both and back: both stay until the one that comes is there.
        let plan = page(&mut stage, 3);
        assert_eq!(plan.keep, [2, 1]);
        assert!(stage.drew(3));
        assert!(page(&mut stage, 3).keep.is_empty());
        let plan = pages(&mut stage, &[2, 1]);
        assert_eq!((plan.ask, plan.keep), (vec![2, 1], vec![3]));
        assert!(stage.drew(1));
        assert_eq!(pages(&mut stage, &[2, 1]).keep, [3], "one is still to come");
        assert!(stage.drew(2));
        assert!(pages(&mut stage, &[2, 1]).keep.is_empty());
        // One of them closed, the other has all of it at once.
        stage.closed(2);
        let plan = page(&mut stage, 1);
        assert_eq!((laid(&plan), plan.close), (vec![(1, true)], vec![2]));
        assert_eq!(plan.laid[0].place, PLACE);
    }

    #[test]
    fn the_host_draws_in_one_pane_and_a_window_stands_in_another() {
        let mut stage = stage();
        let front = [(1, Front::Page, 1.0), (2, Front::Program, 1.0)];
        let plan = stage.next(&front);
        assert_eq!((laid(&plan), plan.programs.len()), (vec![(1, false)], 1));
        assert_eq!(plan.programs[0].1, PLACE.panes(&[1.0, 1.0])[1]);
        stage.drew(1);
        assert_eq!(stage.shown(), [1], "no page is in the other");
        // Something hangs over the window: the host has its picture there meanwhile.
        assert!(stage.said(Some(PLACE), Vec::new(), &[1, 2], &[2], &[], &[1, 2]));
        let plan = stage.next(&front);
        assert_eq!((laid(&plan), plan.programs), (vec![(1, true)], vec![]));
        assert!(stage.said(Some(PLACE), Vec::new(), &[1, 2], &[], &[], &[1, 2]));
        assert_eq!(stage.next(&front).programs.len(), 1);
        // Over all of it, neither is there.
        assert!(stage.said(None, Vec::new(), &[1, 2], &[], &[], &[1, 2]));
        assert_eq!(stage.next(&front), Plan::default());
    }

    #[test]
    fn a_host_is_told_once_of_each_page_that_comes_on_screen_and_goes() {
        let mut stage = stage();
        assert!(!stage.turned_over());
        up(&mut stage, 1);
        assert!(stage.turned_over());
        assert!(!stage.turned_over());
        page(&mut stage, 2);
        assert!(stage.turned_over(), "the one in front is not there yet");
        stage.drew(2);
        assert!(stage.turned_over());
        assert_eq!(stage.shown(), [2]);
    }

    #[test]
    fn a_slow_page_does_not_keep_the_last_one_up() {
        let mut stage = stage();
        up(&mut stage, 1);
        page(&mut stage, 2);
        assert!(stage.late(2));
        assert!(page(&mut stage, 2).keep.is_empty());
        assert!(!stage.late(2));
        assert!(stage.drew(2));
    }

    #[test]
    fn a_page_left_before_it_drew_never_comes_up() {
        let mut stage = stage();
        up(&mut stage, 1);
        page(&mut stage, 2);
        assert_eq!(laid(&page(&mut stage, 1)), [(1, true)]);
        assert!(!stage.drew(2));
        assert_eq!(laid(&page(&mut stage, 1)), [(1, true)]);
    }

    #[test]
    fn a_new_tab_is_drawn_before_the_page_over_it_goes() {
        let mut stage = stage();
        up(&mut stage, 1);
        stage.turned();
        let new = [(2, Front::New, 1.0)];
        let plan = stage.next(&new);
        assert_eq!((plan.keep, plan.waits), (vec![1], true));
        assert!(stage.said(Some(PLACE), Vec::new(), &[2], &[2], &[], &[2]));
        assert_eq!(stage.next(&new), Plan::default());
        // The next page needs no word from the host to come up.
        assert_eq!(page(&mut stage, 1).ask, [1]);
        // One that never says so does not keep the page before it.
        stage.drew(1);
        stage.next(&[(3, Front::New, 1.0)]);
        assert!(stage.gives_up());
        assert_eq!(stage.next(&[(3, Front::New, 1.0)]), Plan::default());
    }

    #[test]
    fn a_word_about_a_tab_left_behind_hides_nothing() {
        let mut stage = stage();
        up(&mut stage, 1);
        assert!(!stage.said(None, Vec::new(), &[2], &[], &[], &[1]));
        assert!(!stage.said(Some(PLACE), Vec::new(), &[2], &[2], &[], &[1]));
        assert_eq!(laid(&page(&mut stage, 1)), [(1, true)]);
    }

    #[test]
    fn a_closed_tabs_page_goes_when_the_next_one_is_there() {
        let mut stage = stage();
        up(&mut stage, 1);
        stage.closed(1);
        stage.turned();
        let plan = page(&mut stage, 2);
        assert_eq!((plan.keep, plan.close), (vec![1], vec![]));
        stage.drew(2);
        assert_eq!(page(&mut stage, 2).close, [1]);
        // One that was behind goes at once.
        stage.closed(3);
        assert_eq!(page(&mut stage, 2).close, [3]);
    }

    const DESK: RoomPlace = RoomPlace {
        x: 300.0,
        y: 183.0,
        width: 744.0,
        height: 400.0,
        over: false,
    };

    /// The desktop, a tab the host draws and has drawn, with the assistant's page 9 on it.
    fn desk(stage: &mut Stage) -> Plan {
        stage.said(Some(PLACE), Vec::new(), &[1], &[1], &[], &[1]);
        stage.next(&[(1, Front::New, 1.0)])
    }

    fn at_desk() -> Stage {
        let mut stage = stage();
        stage.room_at(Some(DESK));
        stage.room_in(Some(9), true);
        assert_eq!(desk(&mut stage).ask, [9]);
        assert!(stage.drew(9));
        assert_eq!(laid(&desk(&mut stage)), [(9, true)]);
        stage
    }

    #[test]
    fn the_assistant_is_seen_once_it_has_something_to_show_and_has_drawn_it() {
        let mut stage = stage();
        up(&mut stage, 1);
        assert!(stage.room_at(Some(DESK)));
        assert!(!stage.room_at(Some(DESK)));
        assert_eq!(desk(&mut stage).laid, [], "there is no page for it yet");
        // It is laid unseen until it says that it is there.
        stage.room_in(Some(9), false);
        let plan = desk(&mut stage);
        assert_eq!((laid(&plan), plan.ask), (vec![(9, false)], vec![]));
        assert!(!stage.drew(9));
        stage.room_in(Some(9), true);
        assert_eq!(desk(&mut stage).ask, [9]);
        assert!(stage.waits_for(9) && desk(&mut stage).ask.is_empty());
        assert!(stage.drew(9));
        let plan = desk(&mut stage);
        assert_eq!(laid(&plan), [(9, true)]);
        let place = plan.laid[0].place;
        assert_eq!((place.x, place.y, place.width), (300.0, 183.0, 744.0));
        assert_eq!((place.viewport, place.tall), (1344.0, 864.0));
        assert!(stage.shows_room() && stage.turned_over());
        assert!(stage.shown().is_empty(), "it is no tab's");
        // Another page for it begins again.
        stage.room_in(Some(10), true);
        assert_eq!(laid(&desk(&mut stage)), [(10, false)]);
    }

    #[test]
    fn the_page_before_the_desktop_stays_until_the_assistant_is_on_it() {
        let mut stage = stage();
        up(&mut stage, 1);
        stage.room_at(Some(DESK));
        stage.room_in(Some(9), true);
        let new = [(2, Front::New, 1.0)];
        stage.said(Some(PLACE), Vec::new(), &[2], &[2], &[], &[2]);
        stage.turned();
        assert_eq!(stage.next(&new).keep, [1]);
        assert!(stage.drew(9));
        let plan = stage.next(&new);
        assert_eq!((laid(&plan), plan.keep), (vec![(9, true)], vec![]));
    }

    #[test]
    fn the_assistant_leaves_the_desktop_with_the_frame_that_has_the_next_page() {
        let mut stage = at_desk();
        // The host has not said yet that there is no room for it now.
        let plan = page(&mut stage, 2);
        assert_eq!(laid(&plan), [(2, false), (9, true)]);
        assert!(stage.drew(2));
        assert_eq!(laid(&page(&mut stage, 2)), [(2, true)]);
        assert!(!stage.shows_room());
        let mut stage = at_desk();
        let plan = stage.next(&[(2, Front::Program, 1.0)]);
        assert_eq!((laid(&plan), plan.programs.len()), (vec![], 1));
        // Said by the host, it goes at once.
        let mut stage = at_desk();
        assert!(stage.room_at(None) && !stage.has_room());
        assert_eq!(desk(&mut stage).laid, []);
    }

    #[test]
    fn over_a_page_the_assistant_keeps_nothing_waiting_and_hides_nothing() {
        let mut stage = stage();
        up(&mut stage, 1);
        stage.room_at(Some(RoomPlace { over: true, ..DESK }));
        stage.room_in(Some(9), true);
        let plan = page(&mut stage, 1);
        assert_eq!(
            (laid(&plan), plan.ask),
            (vec![(1, true), (9, false)], vec![9])
        );
        assert!(stage.drew(9));
        let plan = page(&mut stage, 1);
        assert_eq!(laid(&plan), [(1, true), (9, true)]);
        let over: Vec<bool> = plan.laid.iter().map(|laid| laid.over).collect();
        assert_eq!(over, [false, true], "it is laid last, over the page");
        // The next tab comes up under it, and the page before that is let go.
        let plan = page(&mut stage, 2);
        assert_eq!((laid(&plan)[1], plan.keep), ((9, true), vec![1]));
        assert!(stage.drew(2));
        assert_eq!(
            laid(&page(&mut stage, 2)),
            [(2, true), (9, true)],
            "it is still over it"
        );
    }
}
