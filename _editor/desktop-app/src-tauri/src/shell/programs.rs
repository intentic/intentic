//! THE WINDOWS THAT STAND IN TABS, put there by sway (2026-12-26). The browser says which tab is in front and what room it has
//! (browser/programs.rs); here each window is put over that room, or on a workspace nobody ever sees. A dialog has no tab: it
//! stands over the window it is of, and is out of sight with it. So does a sign-in a page opens, over the tab of that page.
//!
//! Which windows are dialogs is sway's own word, given as one opens: it floats what has a parent or can have one size alone.
//! That is kept with the window by a mark, since every window put in a tab floats from then on.
//!
//! A dialog comes up in the middle of its window, and stays where somebody drags it from there: out of sight and back too
//! ([`Dialog`]). Sway says nothing of a drag, so where one stands is looked at before it is put anywhere else.
//!
//! While something of the strip's hangs over a window, that is out of sight and the page has a picture of it, and of its
//! dialogs (picture.rs). One that reaches onto another monitor would be gone from there, where nothing hangs: it stays, unless
//! it lies over what hangs too ([`Programs::is_clear`]).
//!
//! What can have one size alone has a tab only while its program has no other window: many show a small one first (Discord's
//! updater), and the one they are after takes that tab, whether it comes over the small one or once that is gone
//! ([`Programs::passes`]).
//!
//! One that does not fill its tab's room stands in the middle of it, on the wallpaper. Sway puts it there itself while the
//! window never takes another size, and leaves it in the corner once it does, saying nothing: so its size is looked at a
//! little after it was told one. The first time it is told again, since an answer to an older size, come late, undoes the
//! newer (both seen on jurek with sway 1.12, 2026-12-27).
//!
//! Pure: places.rs hears sway and says to it what this decides.

use crate::seams::{Area, InFront};
use intentic_sway_ipc::{sandbox_tier, Tier};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};

/// The workspace of what is out of sight, which nothing goes to.
pub(super) const APART: &str = "99:Out of sight";

// Also how the OS compositor knows to keep the surface inside this tab (sway-tabs.patch).
const IN_TAB: &str = "intentic-tab-";
/// The end of the mark of one that can have one size alone.
const FIXED: &str = "-fixed";
const OVER: &str = "intentic-over-";
// Above all the others, which the compositor sees to (sway-tabs.patch).
const SMALL: &str = "intentic-small-";
/// How far from the edges of the screen that one is.
const MARGIN: i64 = 16;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Rect {
    pub x: i64,
    pub y: i64,
    pub width: i64,
    pub height: i64,
}

impl Rect {
    /// All of `window`, as it is told where to be and how large. Sway leaves the title of one that has it out of `rect`: with
    /// that missing, an ordinary sandbox's never filled its tab, and was moved down in it.
    pub fn of(window: &Value) -> Option<Self> {
        let side = |side: &str| window["rect"][side].as_i64();
        let title = window["deco_rect"]["height"].as_i64().unwrap_or_default();
        Some(Rect {
            x: side("x")?,
            y: side("y")? - title,
            width: side("width")?,
            height: side("height")? + title,
        })
    }

    /// One this large in the middle of it, or as large as it is.
    pub fn middle(self, (width, height): (i64, i64)) -> Self {
        let (width, height) = (width.min(self.width), height.min(self.height));
        Rect {
            x: self.x + (self.width - width) / 2,
            y: self.y + (self.height - height) / 2,
            width,
            height,
        }
    }

    /// One this large in the corner a page has the least in, or as large as it is.
    fn corner(self, (width, height): (i64, i64)) -> Self {
        let width = width.min(self.width - 2 * MARGIN);
        let height = height.min(self.height - 2 * MARGIN);
        Rect {
            x: self.x + self.width - width - MARGIN,
            y: self.y + self.height - height - MARGIN,
            width,
            height,
        }
    }

    pub fn has(self, (x, y): (f64, f64)) -> bool {
        let within = |at: f64, from: i64, size: i64| at >= from as f64 && at < (from + size) as f64;
        within(x, self.x, self.width) && within(y, self.y, self.height)
    }

    pub fn meets(self, other: Rect) -> bool {
        self.x < other.x + other.width
            && other.x < self.x + self.width
            && self.y < other.y + other.height
            && other.y < self.y + self.height
    }
}

/// A dialog, as far as where it stands goes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Dialog {
    /// The window it is over.
    pub of: i64,
    /// As large as it came.
    size: (i64, i64),
    aside: Option<Aside>,
}

/// Where somebody moved a dialog to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Aside {
    corner: (i64, i64),
    /// Where its window was then.
    of: Rect,
}

impl Dialog {
    /// Where it stands while its window is `at` this place of the `screen`: in the middle of that, or as far from it as it was
    /// moved. All of it is on the screen if it fits there, unless it was moved off it and its window is where it was. One that
    /// was moved to one of the `others`, the screens there are beside that, stays there wherever its window goes. Pure.
    fn place(&self, at: Rect, screen: Rect, others: &[Rect]) -> Rect {
        let (width, height) = self.size;
        let there = |(x, y): (i64, i64)| Rect {
            x,
            y,
            width,
            height,
        };
        let (x, y) = match self.aside {
            None => {
                let middle = at.middle(self.size);
                (middle.x, middle.y)
            }
            Some(Aside { corner, of }) => {
                let right = (2 * at.x + at.width - 2 * of.x - of.width) / 2;
                let down = (2 * at.y + at.height - 2 * of.y - of.height) / 2;
                let moved = there(corner);
                let middle = (corner.0 + width / 2, corner.1 + height / 2);
                let middle = (middle.0 as f64, middle.1 as f64);
                let is_seen = moved.meets(screen) || others.iter().any(|other| moved.meets(*other));
                if ((right, down) == (0, 0) && is_seen)
                    || others.iter().any(|other| other.has(middle))
                {
                    return moved;
                }
                (corner.0 + right, corner.1 + down)
            }
        };
        there((
            x.min(screen.x + screen.width - width).max(screen.x),
            y.min(screen.y + screen.height - height).max(screen.y),
        ))
    }
}

/// What a window is to the tabs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Kind {
    /// It has one; `fixed`, it can be of its own size alone, and stands in the middle.
    Tab { fixed: bool },
    /// It stands over this window.
    OverWindow(i64),
    /// It stands over this tab, on the strip of this window.
    OverTab { strip: String, tab: u32 },
    /// The small window of a video that plays on once its tab was left (browser/small.rs): in a corner of the strip of this
    /// window, whichever tab is in front.
    Small { strip: String },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Known {
    pub kind: Kind,
    pub title: String,
    pub pid: i64,
    /// The sandbox it is of, by the name `ic` has for that.
    pub slug: Option<String>,
    /// What its program calls itself.
    pub app: Option<String>,
    /// It is a small one its program came up with, before any other ([`Programs::passes`]).
    first: bool,
    trusted: bool,
    fullscreen: bool,
    /// As large as it came.
    size: (i64, i64),
    /// It was told a second time to fill its tab's room.
    twice: bool,
    /// As large as it stayed though it was.
    keeps: Option<(i64, i64)>,
    aside: Option<Aside>,
}

impl Known {
    fn dialog(&self) -> Option<Dialog> {
        let Kind::OverWindow(of) = self.kind else {
            return None;
        };
        let (size, aside) = (self.size, self.aside);
        Some(Dialog { of, size, aside })
    }

    fn mark(&self, id: i64) -> String {
        let mark = match self.kind {
            Kind::Tab { fixed } => format!("{IN_TAB}{id}{}", if fixed { FIXED } else { "" }),
            Kind::OverWindow(of) => format!("{OVER}{id}-{of}"),
            Kind::OverTab { .. } => format!("{OVER}{id}"),
            Kind::Small { .. } => format!("{SMALL}{id}"),
        };
        // The tab names the sandbox. An untrusted window keeps its frame as well.
        let bare = self.trusted && matches!(self.kind, Kind::Tab { .. });
        let border = if bare { ", border none" } else { "" };
        format!("mark --add {mark}{border}")
    }
}

/// A strip there is: the workspace it fills, and where that is on the screens.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Strip {
    pub label: String,
    pub workspace: String,
    /// Its window.
    pub window: i64,
    pub rect: Rect,
}

impl Strip {
    /// The place on the screens of what is `at` this one of its page.
    fn on_screen(&self, at: Area) -> Rect {
        Rect {
            x: self.rect.x + at.x.round() as i64,
            y: self.rect.y + at.y.round() as i64,
            width: at.width.round() as i64,
            height: at.height.round() as i64,
        }
    }

    /// Whether it is on another monitor than `other`: the private tabs' is on one that has its own.
    fn is_beside(&self, other: &Strip) -> bool {
        !self.rect.meets(other.rect)
    }

    /// The monitors it is not on.
    fn others(&self, strips: &[Strip]) -> Vec<Rect> {
        let others = strips.iter().filter(|other| self.is_beside(other));
        others.map(|other| other.rect).collect()
    }
}

/// Where a window is put: on this workspace, there.
type Put = (String, Rect);

#[derive(Debug, Clone, Default)]
pub(super) struct Programs {
    known: BTreeMap<i64, Known>,
    /// What each strip has in front.
    fronts: HashMap<String, InFront>,
    /// Marks to apply before placement in the same request, including dialogs that acquired a tab.
    marks: HashMap<i64, String>,
    /// Where each window was put last; out of sight by none.
    put: HashMap<i64, Option<Put>>,
    /// The size each in sight was told to have, and the windows to be told it again.
    told: HashMap<i64, (i64, i64)>,
    again: HashSet<i64>,
    /// The windows that had the keyboard, the last at the end.
    had_keys: Vec<i64>,
}

/// What a window is called, by the first of its names that says anything. Pure.
pub(super) fn called(window: &Value) -> String {
    const LONGEST: usize = 200;
    let names = [
        &window["name"],
        &window["app_id"],
        &window["sandbox_app_id"],
    ];
    let mut names = names.into_iter().filter_map(|name| name.as_str());
    let name = names.find(|name| !name.trim().is_empty());
    name.unwrap_or_default()
        .trim()
        .chars()
        .take(LONGEST)
        .collect()
}

/// The window that `window`, a dialog, stands over, by its mark. Pure.
fn over(window: &Value) -> Option<i64> {
    let id = window["id"].as_i64()?.to_string();
    let marks = window["marks"].as_array()?.iter();
    marks.filter_map(Value::as_str).find_map(|mark| {
        let (own, of) = mark.strip_prefix(OVER)?.split_once('-')?;
        (own == id).then(|| of.parse().ok()).flatten()
    })
}

fn slug_of(window: &Value) -> Option<String> {
    sandbox_tier(window)?;
    window["sandbox_app_id"].as_str().map(str::to_string)
}

impl Programs {
    pub fn get(&self, window: i64) -> Option<&Known> {
        self.known.get(&window)
    }

    /// Every window that has a tab.
    pub fn tabs(&self) -> impl Iterator<Item = (i64, &Known)> {
        let known = self.known.iter().map(|(window, known)| (*window, known));
        known.filter(|(_, known)| matches!(known.kind, Kind::Tab { .. }))
    }

    /// Register a sandbox window on opening or on shell startup. None for one known already. `awaited`, a tab waits for a window
    /// of that sandbox's: a small one of a program that has no other is what it waits for, and no dialog of another program's.
    pub fn opened(&mut self, window: &Value, awaited: bool) -> Option<()> {
        let slug = slug_of(window)?;
        let id = window["id"].as_i64()?;
        let pid = window["pid"].as_i64()?;
        let marks = window["marks"].as_array().into_iter().flatten();
        let marks: Vec<&str> = marks.filter_map(Value::as_str).collect();
        let in_tab = marks.iter().find(|mark| mark.starts_with(IN_TAB));
        let floats = window["type"] == "floating_con";
        let kind = match (over(window), in_tab) {
            (Some(of), _) => Kind::OverWindow(of),
            // Every one of them floats by now, whatever it did as it opened.
            (None, Some(mark)) => Kind::Tab {
                fixed: mark.ends_with(FIXED),
            },
            (None, None) if !floats => Kind::Tab { fixed: false },
            (None, None) => match self.owner(pid, (!awaited).then_some(&slug)) {
                Some(of) => Kind::OverWindow(of),
                None => Kind::Tab { fixed: true },
            },
        };
        let first = in_tab.is_none() && kind == (Kind::Tab { fixed: true });
        let has_room = kind == (Kind::Tab { fixed: false });
        self.add(window, kind, Some(slug))?;
        if has_room {
            self.put_over(id, pid);
        }
        if let Some(known) = self.known.get_mut(&id) {
            known.first = first;
        }
        Some(())
    }

    /// The small windows process `pid` has in tabs of their own stand over its `window` from now on, which has their place: as
    /// they would had they come after it.
    fn put_over(&mut self, window: i64, pid: i64) {
        for (&id, known) in &mut self.known {
            if known.pid != pid || known.kind != (Kind::Tab { fixed: true }) {
                continue;
            }
            known.kind = Kind::OverWindow(window);
            self.put.remove(&id);
            self.told.remove(&id);
            let mark = format!("unmark {IN_TAB}{id}{FIXED}, {}", known.mark(id));
            self.marks.insert(id, mark);
            let fronts = self.fronts.values_mut();
            let standing =
                fronts.flat_map(|front| front.windows.iter_mut().chain(&mut front.pictured));
            for its in standing.filter(|standing| standing.window == id) {
                its.window = window;
            }
        }
    }

    /// The windows that stand over `window`.
    pub fn over(&self, window: i64) -> impl Iterator<Item = i64> + '_ {
        let known = self.known.iter();
        let over = known.filter(move |(_, known)| known.kind == Kind::OverWindow(window));
        over.map(|(id, _)| *id)
    }

    /// Every dialog there is.
    pub fn dialogs(&self) -> impl Iterator<Item = (i64, Dialog)> + '_ {
        let known = self.known.iter();
        known.filter_map(|(window, known)| Some((*window, known.dialog()?)))
    }

    /// Whether one that is in sight is about to be put elsewhere, or its window is about to go ([`Programs::dragged`]).
    pub fn moves_a_dialog(&self, strips: &[Strip]) -> bool {
        let moves = |put: &Put, window: i64| Some(put) != self.place(window, strips).as_ref();
        let goes =
            |window: i64| self.seen(window).is_some() && self.place(window, strips).is_none();
        self.dialogs().any(|(window, Dialog { of, .. })| {
            let put = self.seen(window);
            put.is_some_and(|put| moves(put, window) || goes(of))
        })
    }

    /// The dialogs the page of `strip` is to draw, each with its place on the screens: out of sight, though the tab of its
    /// window is in front.
    pub fn drawn_on(&self, strip: &Strip, strips: &[Strip]) -> BTreeMap<i64, Rect> {
        let place = |(window, _): (i64, Dialog)| {
            let (its, at, is_seen) = self.stands(window, strips)?;
            let is_there =
                at.meets(strip.rect) && (its.label == strip.label || strip.is_beside(its));
            (is_there && !is_seen).then_some((window, at))
        };
        self.dialogs().filter_map(place).collect()
    }

    /// Sway has `windows` like this now: a dialog that is not where it was put was moved there, and stays so far from the middle
    /// of its window from now on.
    pub fn dragged(&mut self, windows: &[&Value]) {
        let at = |id: i64| {
            let window = windows.iter().find(|window| window["id"] == id)?;
            let is_full = window["fullscreen_mode"].as_i64().unwrap_or_default() != 0;
            Rect::of(window).filter(|_| !is_full)
        };
        let corner = |at: Rect| (at.x, at.y);
        let aside = |(window, Dialog { of, .. }): (i64, Dialog)| {
            let (_, put) = self.seen(window)?;
            let (_, its) = self.seen(of)?;
            // With both of them elsewhere it is the screen that is another, and sway that moved them.
            let is_there = corner(at(of)?) == corner(*its);
            let corner = Some(corner(at(window)?)).filter(|now| *now != corner(*put));
            let (corner, of) = (corner.filter(|_| is_there)?, *its);
            Some((window, Aside { corner, of }))
        };
        let moved: Vec<(i64, Aside)> = self.dialogs().filter_map(aside).collect();
        for (window, aside) in moved {
            if let Some(known) = self.known.get_mut(&window) {
                known.aside = Some(aside);
            }
        }
    }

    /// Whether `window` may only have been on the way to the one its program is about, which comes some time after it closed.
    pub fn passes(&self, window: i64) -> bool {
        let known = self.known.get(&window);
        known.is_some_and(|known| known.first && known.kind == Kind::Tab { fixed: true })
    }

    /// `window`, one of the app's own or of the browser's engine, is `kind`.
    pub fn add(&mut self, window: &Value, kind: Kind, slug: Option<String>) -> Option<()> {
        let id = window["id"].as_i64()?;
        if self.known.contains_key(&id) {
            return None;
        }
        let rect = Rect::of(window)?;
        let known = Known {
            kind,
            title: called(window),
            pid: window["pid"].as_i64()?,
            slug,
            app: window["app_id"].as_str().map(str::to_string),
            first: false,
            trusted: sandbox_tier(window) == Some(Tier::Trusted),
            fullscreen: window["fullscreen_mode"].as_i64().unwrap_or_default() != 0,
            size: (rect.width, rect.height),
            twice: false,
            keeps: None,
            aside: None,
        };
        self.marks.insert(id, known.mark(id));
        self.known.insert(id, known);
        Some(())
    }

    /// The window a dialog of process `pid`, or else of sandbox `slug`, stands over: the one of its last used.
    fn owner(&self, pid: i64, slug: Option<&String>) -> Option<i64> {
        let used = |window: &i64| self.had_keys.iter().position(|had| had == window);
        let last = |is_its: &dyn Fn(&Known) -> bool| {
            let its = self.tabs().filter(|(_, known)| is_its(known));
            its.map(|(window, _)| window).max_by_key(used)
        };
        last(&|known| known.pid == pid)
            .or_else(|| last(&|known| slug.is_some() && known.slug.as_ref() == slug))
    }

    /// `window` is called `title` now: whether that is news of one with a tab.
    pub fn renamed(&mut self, window: i64, title: String) -> bool {
        let Some(known) = self.known.get_mut(&window) else {
            return false;
        };
        let is_news = known.title != title;
        known.title = title;
        is_news && matches!(known.kind, Kind::Tab { .. })
    }

    /// `window` has the keyboard: the one whose tab the person is at with that.
    pub fn has_keys(&mut self, window: i64) -> Option<i64> {
        let of = match self.known.get(&window)?.kind {
            Kind::Tab { .. } => window,
            Kind::OverWindow(of) => of,
            Kind::OverTab { .. } | Kind::Small { .. } => return None,
        };
        self.had_keys.retain(|had| *had != of);
        self.had_keys.push(of);
        Some(of)
    }

    /// `window` is gone. What stood over it and is still there has a tab of its own from now on. Whether it had one.
    pub fn gone(&mut self, window: i64) -> bool {
        self.put.remove(&window);
        self.told.remove(&window);
        self.again.remove(&window);
        self.marks.remove(&window);
        self.had_keys.retain(|had| *had != window);
        for (&id, known) in &mut self.known {
            if known.kind == Kind::OverWindow(window) {
                known.kind = Kind::Tab { fixed: true };
                known.first = false;
                self.put.remove(&id);
                self.marks.insert(
                    id,
                    format!("unmark {OVER}{id}-{window}, {}", known.mark(id)),
                );
            }
        }
        let gone = self.known.remove(&window);
        gone.is_some_and(|gone| matches!(gone.kind, Kind::Tab { .. }))
    }

    /// This is in front on the strip of `label`.
    pub fn stand(&mut self, label: &str, front: InFront) {
        self.fronts.insert(label.to_string(), front);
    }

    /// The strip the tab of `window` is in front on, the place of that on the screens, all of which the window may not fill, and
    /// whether it is there and no picture of it.
    fn tab<'a>(&self, window: i64, strips: &'a [Strip]) -> Option<(&'a Strip, Rect, bool)> {
        strips.iter().find_map(|strip| {
            let front = self.fronts.get(&strip.label)?;
            let there = front.windows.iter().map(|its| (its, true));
            let mut all = there.chain(front.pictured.iter().map(|its| (its, false)));
            let (its, is_there) = all.find(|(its, _)| its.window == window)?;
            Some((strip, strip.on_screen(its.at), is_there))
        })
    }

    /// The place on the screens of the tab `window` stands in.
    fn room(&self, window: i64, strips: &[Strip]) -> Option<Rect> {
        let (_, room, is_there) = self.tab(window, strips)?;
        is_there.then_some(room)
    }

    /// Where `window` is to be, with `strips` as they are.
    fn place(&self, window: i64, strips: &[Strip]) -> Option<Put> {
        let (strip, at, is_seen) = self.stands(window, strips)?;
        is_seen.then(|| (strip.workspace.clone(), at))
    }

    /// Whether a dialog `at` this place, whose window is on `strip` and out of sight, can stay: it reaches onto another
    /// monitor, and lies over nothing that hangs on this one.
    fn is_clear(&self, at: Rect, strip: &Strip, others: &[Rect]) -> bool {
        let front = self.fronts.get(&strip.label);
        let mut hanging = front.into_iter().flat_map(|front| &front.hanging);
        others.iter().any(|other| at.meets(*other))
            && !hanging.any(|over| at.meets(strip.on_screen(*over)))
    }

    /// The strip `window` is in front on, where it stands on the screens, and whether it is seen there: with something hanging
    /// over it, that is where it was and will be again.
    fn stands<'a>(&self, window: i64, strips: &'a [Strip]) -> Option<(&'a Strip, Rect, bool)> {
        let known = self.known.get(&window)?;
        match &known.kind {
            Kind::Tab { fixed } => {
                let (strip, room, is_there) = self.tab(window, strips)?;
                let size = if *fixed {
                    Some(known.size)
                } else if self.told.get(&window) == Some(&(room.width, room.height)) {
                    known.keeps
                } else {
                    // A size the client kept in its old pane does not constrain the new one.
                    None
                };
                Some((strip, size.map_or(room, |size| room.middle(size)), is_there))
            }
            Kind::OverWindow(of) => {
                let (strip, at, is_there) = self.stands(*of, strips)?;
                let others = strip.others(strips);
                let place = known.dialog()?.place(at, strip.rect, &others);
                Some((
                    strip,
                    place,
                    is_there || self.is_clear(place, strip, &others),
                ))
            }
            Kind::OverTab { strip: label, tab } => {
                let strip = strips.iter().find(|strip| strip.label == *label)?;
                let is_front = self.fronts.get(label)?.tabs.contains(tab);
                is_front.then(|| (strip, strip.rect.middle(known.size), true))
            }
            Kind::Small { strip: label } => {
                let strip = strips.iter().find(|strip| strip.label == *label)?;
                Some((strip, strip.rect.corner(known.size), true))
            }
        }
    }

    /// The size `window` is told to have where it is in sight: all the room of its tab, or its own where it can have no other.
    /// None for one that stands over another, which is as large as it likes.
    fn size_for(&self, window: i64, strips: &[Strip]) -> Option<(i64, i64)> {
        let known = self.known.get(&window)?;
        let Kind::Tab { fixed } = known.kind else {
            return None;
        };
        if known.fullscreen {
            return None;
        }
        let room = self.room(window, strips)?;
        let room = if fixed { room.middle(known.size) } else { room };
        Some((room.width, room.height))
    }

    /// `window` is seen to be of `size` now. One of another than its tab's room is told that again, and after that stays as it is,
    /// in the middle of what it leaves free.
    pub fn sized(&mut self, window: i64, size: (i64, i64), strips: &[Strip]) {
        let room = self.room(window, strips);
        let (Some(room), Some(known)) = (room, self.known.get_mut(&window)) else {
            return;
        };
        if known.fullscreen || known.kind != (Kind::Tab { fixed: false }) {
            return;
        }
        let leaves_room = size.0 < room.width || size.1 < room.height;
        known.keeps = (leaves_room && known.twice).then_some(size);
        if size != (room.width, room.height) && !known.twice {
            known.twice = true;
            self.again.insert(window);
        }
    }

    /// Sway commits a layout after each IPC request. Move both sides of a divider together, with dialogs last.
    /// Returns whether a resize was sent, so the shell can check the resulting sizes.
    pub fn arrange(&mut self, strips: &[Strip], send: impl FnOnce(&str) -> bool) -> bool {
        let mut commands = Vec::new();
        let mut dialogs = Vec::new();
        let mut changes = Vec::new();
        let mut resized = false;
        for (&window, known) in &self.known {
            let size = self.size_for(window, strips);
            let is_new = self.told.get(&window).copied() != size;
            let again = self.again.contains(&window);
            let to = self.place(window, strips);
            if !is_new && !again && self.put.get(&window) == Some(&to) {
                continue;
            }

            let over = !matches!(known.kind, Kind::Tab { .. });
            let mut steps = Vec::new();
            if let Some(mark) = self.marks.get(&window) {
                steps.push(mark.clone());
            }
            if let Some((workspace, rect)) = &to {
                let here = self.seen(window).filter(|(at, _)| at == workspace);
                if here.is_none() {
                    steps.push(format!(
                        "floating enable, sticky disable, move container to workspace \"{workspace}\""
                    ));
                }
                // A fullscreen window still follows its tab between workspaces, but owns the whole output.
                if !known.fullscreen {
                    let Rect { x, y, .. } = rect;
                    if let Some((width, height)) = size.filter(|_| is_new || again) {
                        steps.push(format!("resize set {width} px {height} px"));
                        resized = true;
                    }
                    // Sway resizes about the centre, so even an unchanged left edge must be positioned again.
                    steps.push(format!("move absolute position {x} px {y} px"));
                }
            } else {
                steps.push(format!("move container to workspace \"{APART}\""));
            }
            if steps.is_empty() {
                continue;
            }
            let batch = if over { &mut dialogs } else { &mut commands };
            batch.push(format!("[con_id={window}] {}", steps.join(", ")));
            changes.push((window, to, size));
        }
        if changes.is_empty() {
            return false;
        }
        commands.append(&mut dialogs);
        if send(&commands.join("; ")) {
            self.marks.clear();
            for (window, to, size) in changes {
                self.again.remove(&window);
                let previous = match size {
                    Some(size) => self.told.insert(window, size),
                    None => self.told.remove(&window),
                };
                if previous != size {
                    if let Some(known) = self.known.get_mut(&window) {
                        (known.twice, known.keeps) = (false, None);
                    }
                }
                self.put.insert(window, to);
            }
            resized
        } else {
            // Some commands may have run. Re-establish these placements on the next pass.
            for (window, _, _) in changes {
                self.put.remove(&window);
                self.told.remove(&window);
            }
            false
        }
    }

    pub fn fullscreen(&mut self, window: i64, fullscreen: bool) {
        if let Some(known) = self.known.get_mut(&window) {
            known.fullscreen = fullscreen;
            if !fullscreen {
                // Sway restores the pre-fullscreen rectangle, which may no longer be the tab's.
                self.put.remove(&window);
                self.told.remove(&window);
                self.again.remove(&window);
            }
        }
    }

    /// Where `window` is on the screens now.
    pub fn seen(&self, window: i64) -> Option<&Put> {
        self.put.get(&window)?.as_ref()
    }

    /// The window that has the keyboard for `window`: a dialog of it, where one is up.
    pub fn typed_in(&self, window: i64) -> i64 {
        let over = |known: &Known| known.kind == Kind::OverWindow(window);
        let up = self.known.iter().rev().find(|(_, known)| over(known));
        up.map_or(window, |(dialog, _)| *dialog)
    }

    /// Whether a window that is in front on the strip of `label` may fill the screen: going to that strip leaves it be.
    pub fn stands_on(&self, label: &str, window: i64) -> bool {
        let front = self.fronts.get(label);
        front.is_some_and(|front| front.windows.iter().any(|at| at.window == window))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::seams::Standing;
    use serde_json::json;

    /// Discord's updater, over which its own window comes.
    #[test]
    fn a_small_window_makes_way_for_the_one_its_program_is_about() {
        let mut programs = Programs::default();
        programs.opened(&window(41, 7, "floating_con", "home"), false);
        assert!(programs.passes(41));
        programs.stand("browser-1", front(vec![3], vec![standing(41, 0.0, 1920.0)]));
        programs.arrange(&strips(), |_| true);
        programs.opened(&window(42, 7, "con", "home"), false);
        assert_eq!(programs.over(42).collect::<Vec<_>>(), vec![41]);
        let tabs = |programs: &Programs| programs.tabs().map(|(id, _)| id).collect::<Vec<_>>();
        assert_eq!(tabs(&programs), vec![42]);
        assert!(!programs.passes(41), "that one is there already");
        // At once in its place, and the small one over it.
        let mut said = String::new();
        programs.arrange(&strips(), |command| {
            said = command.to_string();
            true
        });
        assert!(said.contains("resize set 1920 px 1000 px"), "{said}");
        assert!(
            said.contains(
                "[con_id=41] unmark intentic-tab-41-fixed, mark --add intentic-over-41-42"
            ),
            "{said}"
        );
        assert!(!programs.gone(41), "it has no tab any more");
        assert_eq!(tabs(&programs), vec![42]);
    }

    #[test]
    fn a_small_window_is_on_the_way_to_another_only_where_its_program_came_up_with_it() {
        let mut programs = Programs::default();
        programs.opened(&window(41, 7, "con", "home"), false);
        programs.opened(&window(51, 7, "floating_con", "home"), false);
        assert!(!programs.passes(41));
        assert!(!programs.passes(51));
        programs.gone(41);
        assert!(!programs.passes(51), "a question that outlived its window");
        // Of another program, it is a dialog of what is there, unless one is waited for.
        programs.opened(&window(42, 8, "con", "home"), false);
        programs.opened(&window(52, 9, "floating_con", "home"), false);
        programs.opened(&window(53, 10, "floating_con", "home"), true);
        assert!(!programs.passes(52));
        assert!(programs.passes(53));
    }

    fn window(id: i64, pid: i64, kind: &str, slug: &str) -> Value {
        json!({
            "id": id, "pid": pid, "type": kind, "name": format!("Window {id}"), "marks": [],
            "sandbox_engine": "dev.intentic.trusted-sandbox", "sandbox_app_id": slug,
            "rect": { "x": 0, "y": 0, "width": 400, "height": 200 },
        })
    }

    fn strips() -> Vec<Strip> {
        let strip = |nth: i64| Strip {
            label: format!("browser-{nth}"),
            workspace: format!("{nth}:Intentic Browser"),
            window: nth,
            rect: Rect {
                x: 1920 * (nth - 1),
                y: 0,
                width: 1920,
                height: 1080,
            },
        };
        vec![strip(1), strip(2)]
    }

    fn standing(window: i64, x: f64, width: f64) -> Standing {
        let (y, height) = (80.0, 1000.0);
        let at = Area {
            x,
            y,
            width,
            height,
        };
        Standing { window, at }
    }

    fn front(tabs: Vec<u32>, windows: Vec<Standing>) -> InFront {
        InFront {
            tabs,
            windows,
            ..InFront::default()
        }
    }

    fn arrange(programs: &mut Programs) -> String {
        let mut sent = String::new();
        let resized = programs.arrange(&strips(), |command| {
            sent = command.to_string();
            true
        });
        assert_eq!(
            resized,
            sent.contains("resize set"),
            "only schedule size checks for resizes"
        );
        sent
    }

    #[test]
    fn a_program_is_over_its_tabs_room_and_out_of_sight_behind_another() {
        let mut programs = Programs::default();
        assert!(programs
            .opened(&window(41, 7, "con", "home"), false)
            .is_some());
        assert_eq!(
            programs.opened(&window(41, 7, "con", "home"), false),
            None,
            "known"
        );
        assert_eq!(
            arrange(&mut programs),
            "[con_id=41] mark --add intentic-tab-41, border none, move container to workspace \"99:Out of sight\""
        );
        programs.stand("browser-2", front(vec![5], vec![standing(41, 0.0, 1920.0)]));
        assert_eq!(
            arrange(&mut programs),
            concat!(
                "[con_id=41] floating enable, sticky disable, move container to workspace \"2:Intentic Browser\", ",
                "resize set 1920 px 1000 px, move absolute position 1920 px 80 px"
            )
        );
        assert!(arrange(&mut programs).is_empty(), "it is there");
        assert_eq!(programs.seen(41).map(|(_, rect)| rect.x), Some(1920));
        programs.stand("browser-2", front(vec![6], Vec::new()));
        assert_eq!(
            arrange(&mut programs),
            "[con_id=41] move container to workspace \"99:Out of sight\""
        );
        assert_eq!(programs.seen(41), None);
        assert!(programs.gone(41) && !programs.gone(41));
    }

    #[test]
    fn a_divider_moves_neighbours_in_one_request_without_moving_them_between_workspaces() {
        let mut programs = Programs::default();
        for id in 41..=43 {
            programs.opened(&window(id, 7, "con", "home"), false);
        }
        let panes = |left: f64| {
            vec![
                standing(41, 0.0, left),
                standing(42, left + 8.0, 1269.0 - left),
                standing(43, 1285.0, 635.0),
            ]
        };
        programs.stand("browser-1", front(vec![1, 2, 3], panes(635.0)));
        arrange(&mut programs);
        programs.stand("browser-1", front(vec![1, 2, 3], panes(500.0)));
        assert_eq!(
            arrange(&mut programs),
            concat!(
                "[con_id=41] resize set 500 px 1000 px, move absolute position 0 px 80 px; ",
                "[con_id=42] resize set 769 px 1000 px, move absolute position 508 px 80 px"
            )
        );
        assert!(arrange(&mut programs).is_empty());
    }

    #[test]
    fn a_failed_request_retries_the_mark_and_placement_together() {
        let mut programs = Programs::default();
        programs.opened(&window(41, 7, "con", "home"), false);
        programs.stand(
            "browser-1",
            front(vec![1, 2, 3], vec![standing(41, 0.0, 635.0)]),
        );
        assert!(!programs.arrange(&strips(), |_| false));
        assert!(programs.seen(41).is_none());
        let again = arrange(&mut programs);
        assert!(again
            .starts_with("[con_id=41] mark --add intentic-tab-41, border none, floating enable"));
        assert!(again.contains("resize set 635 px 1000 px"));
    }

    #[test]
    fn a_fullscreen_window_takes_the_latest_pane_only_on_exit() {
        let mut programs = Programs::default();
        programs.opened(&window(41, 7, "con", "home"), false);
        programs.stand(
            "browser-1",
            front(vec![1, 2, 3], vec![standing(41, 0.0, 635.0)]),
        );
        arrange(&mut programs);
        programs.fullscreen(41, true);
        programs.stand(
            "browser-1",
            front(vec![1, 2, 3], vec![standing(41, 0.0, 320.0)]),
        );
        assert!(arrange(&mut programs).is_empty());
        programs.fullscreen(41, false);
        assert!(arrange(&mut programs)
            .ends_with("resize set 320 px 1000 px, move absolute position 0 px 80 px"));
    }

    #[test]
    fn a_dialog_stands_over_the_window_it_is_of_and_goes_with_it() {
        let mut programs = Programs::default();
        programs.opened(&window(41, 7, "con", "home"), false);
        programs.opened(&window(42, 8, "con", "home"), false);
        programs.opened(&window(43, 9, "con", "lab"), false);
        programs.has_keys(42);
        // By its process, and by its sandbox where that has none: the one used last.
        programs.opened(&window(51, 7, "floating_con", "home"), false);
        programs.opened(&window(52, 99, "floating_con", "home"), false);
        let kind = |programs: &Programs, id: i64| programs.get(id).unwrap().kind.clone();
        assert_eq!(kind(&programs, 51), Kind::OverWindow(41));
        assert_eq!(kind(&programs, 52), Kind::OverWindow(42));
        assert_eq!(programs.typed_in(41), 51);
        programs.stand("browser-1", front(vec![5], vec![standing(41, 0.0, 1000.0)]));
        let commands = arrange(&mut programs);
        // In the middle of it, after it, and as large as it came.
        let dialog = commands
            .split("; ")
            .find(|command| command.starts_with("[con_id=51]"))
            .unwrap();
        assert!(
            commands.find(dialog).unwrap()
                > commands.find("move absolute position 0 px 80 px").unwrap()
        );
        assert!(dialog.ends_with("move absolute position 300 px 480 px"));
        assert!(!dialog.contains("resize"));
        assert_eq!(programs.has_keys(51), Some(41), "the person is at that tab");
        programs.stand("browser-1", front(vec![6], Vec::new()));
        assert_eq!(arrange(&mut programs).matches(APART).count(), 2);
        // One that is left without its window has a tab.
        assert!(programs.gone(41));
        assert_eq!(kind(&programs, 51), Kind::Tab { fixed: true });
        programs.stand("browser-1", front(vec![7], vec![standing(51, 0.0, 320.0)]));
        let promoted = arrange(&mut programs);
        assert!(promoted.starts_with(
            "[con_id=51] unmark intentic-over-51-41, mark --add intentic-tab-51-fixed, border none"
        ));
        assert!(promoted.ends_with("resize set 320 px 200 px, move absolute position 0 px 480 px"));
    }

    /// Dialog 51 over window 41, which has all the room of a tab, and what sway then says of both: moved by this much from there.
    fn with_a_dialog() -> (Programs, impl Fn(&Programs, i64, i64) -> [Value; 2]) {
        let mut programs = Programs::default();
        programs.opened(&window(41, 7, "con", "home"), false);
        programs.opened(&window(51, 7, "floating_con", "home"), false);
        programs.stand("browser-1", front(vec![5], vec![standing(41, 0.0, 1920.0)]));
        arrange(&mut programs);
        let said = |programs: &Programs, right: i64, down: i64| {
            [(41, 0, 0), (51, right, down)].map(|(id, right, down)| {
                let (_, at) = programs.seen(id).unwrap();
                let (x, y) = (at.x + right, at.y + down);
                json!({ "id": id, "rect": { "x": x, "y": y, "width": at.width, "height": at.height } })
            })
        };
        (programs, said)
    }

    fn at(programs: &Programs, window: i64) -> Option<(i64, i64)> {
        programs.seen(window).map(|(_, rect)| (rect.x, rect.y))
    }

    #[test]
    fn a_dialog_dragged_aside_comes_back_to_where_that_was() {
        let (mut programs, said) = with_a_dialog();
        assert_eq!(at(&programs, 51), Some((760, 480)));
        assert!(!programs.moves_a_dialog(&strips()), "it is there");
        // Partly off the screen, as somebody has one out of the way.
        let dragged = said(&programs, 1000, -300);
        programs.stand("browser-1", front(vec![5], Vec::new()));
        assert!(programs.moves_a_dialog(&strips()));
        programs.dragged(&dragged.iter().collect::<Vec<_>>());
        arrange(&mut programs);
        assert_eq!(at(&programs, 51), None);
        assert!(!programs.moves_a_dialog(&strips()), "none is in sight");
        programs.stand("browser-1", front(vec![5], vec![standing(41, 0.0, 1920.0)]));
        let commands = arrange(&mut programs);
        assert!(
            commands.ends_with("move absolute position 1760 px 180 px"),
            "{commands}"
        );
        // Nobody moved it since.
        let there = said(&programs, 0, 0);
        programs.dragged(&there.iter().collect::<Vec<_>>());
        assert!(arrange(&mut programs).is_empty());
    }

    #[test]
    fn a_dialog_dragged_aside_goes_along_with_its_window_and_stays_in_reach() {
        let (mut programs, said) = with_a_dialog();
        let dragged = said(&programs, -500, 200);
        programs.dragged(&dragged.iter().collect::<Vec<_>>());
        let mut stands = |x: f64, width: f64| {
            programs.stand("browser-1", front(vec![5], vec![standing(41, x, width)]));
            arrange(&mut programs);
            at(&programs, 51).unwrap()
        };
        // As far from the middle of each: that of the right half, of the left, and of all of it again.
        assert_eq!(stands(964.0, 956.0), (742, 680));
        assert_eq!(stands(0.0, 956.0), (0, 680), "it would be off the screen");
        assert_eq!(stands(0.0, 1920.0), (260, 680));
    }

    /// The page has a picture of window 41 on the first monitor, over all of which its tab is, and this hangs there.
    fn pictured(hanging: (f64, f64, f64, f64)) -> InFront {
        let (x, y, width, height) = hanging;
        let hanging = Area {
            x,
            y,
            width,
            height,
        };
        InFront {
            tabs: vec![5],
            pictured: vec![standing(41, 0.0, 1920.0)],
            hanging: vec![hanging],
            ..InFront::default()
        }
    }

    /// Dialog 51, dragged by this much, once a panel hangs at the right of the first monitor, and the pages that are to draw it.
    fn under_a_panel(right: i64, down: i64) -> (Programs, Vec<String>) {
        let (mut programs, said) = with_a_dialog();
        let dragged = said(&programs, right, down);
        programs.stand("browser-1", pictured((1500.0, 40.0, 400.0, 300.0)));
        assert!(programs.moves_a_dialog(&strips()));
        programs.dragged(&dragged.iter().collect::<Vec<_>>());
        arrange(&mut programs);
        assert_eq!(at(&programs, 41), None);
        let strips = strips();
        let on = strips
            .iter()
            .filter(|strip| !programs.drawn_on(strip, &strips).is_empty());
        let on = on.map(|strip| strip.label.clone()).collect();
        (programs, on)
    }

    #[test]
    fn a_dialog_on_another_monitor_stays_there_while_a_panel_hangs_over_its_window() {
        // Its middle is at 960, 580. On this monitor alone, it goes with its window.
        let (programs, on) = under_a_panel(-300, 0);
        assert_eq!((at(&programs, 51), on), (None, vec!["browser-1".into()]));
        // Over there.
        let (mut programs, on) = under_a_panel(2000, 100);
        assert_eq!((at(&programs, 51), on), (Some((2760, 580)), Vec::new()));
        // Nor is it told anything once its window is back.
        programs.stand("browser-1", front(vec![5], vec![standing(41, 0.0, 1920.0)]));
        assert!(!arrange(&mut programs).contains("con_id=51"));
        // Behind another tab, it is out of sight wherever it was.
        programs.stand("browser-1", front(vec![6], Vec::new()));
        arrange(&mut programs);
        assert_eq!(at(&programs, 51), None);
        let first = &strips()[0];
        assert!(programs.drawn_on(first, &strips()).is_empty());
        // Across both, beside the panel, and under it: there each page has its part to draw.
        let (programs, on) = under_a_panel(1000, 100);
        assert_eq!((at(&programs, 51), on), (Some((1760, 580)), Vec::new()));
        let (programs, on) = under_a_panel(1000, -300);
        let both = vec!["browser-1".into(), "browser-2".into()];
        assert_eq!((at(&programs, 51), on), (None, both));
    }

    #[test]
    fn a_dialog_on_another_monitor_is_not_moved_by_its_window_and_is_back_once_that_monitor_goes() {
        let (mut programs, said) = with_a_dialog();
        let dragged = said(&programs, 2000, 100);
        programs.dragged(&dragged.iter().collect::<Vec<_>>());
        programs.stand(
            "browser-1",
            front(vec![5], vec![standing(41, 964.0, 956.0)]),
        );
        arrange(&mut programs);
        assert_eq!(at(&programs, 51), Some((2760, 580)));
        let left = [strips().remove(0)];
        programs.arrange(&left, |_| true);
        assert_eq!(at(&programs, 51), Some((1520, 580)));
        // The private tabs' strip is on the monitor of another, and no monitor of its own.
        let mut private = strips().remove(0);
        private.label = "browser-3".into();
        assert!(left[0].others(&[left[0].clone(), private]).is_empty());
    }

    #[test]
    fn a_dialog_the_screen_was_changed_under_was_not_dragged() {
        let (mut programs, said) = with_a_dialog();
        let mut moved = said(&programs, -200, 40);
        moved[0]["rect"]["x"] = json!(-300);
        programs.dragged(&moved.iter().collect::<Vec<_>>());
        // Nor one that fills the screen.
        let mut full = said(&programs, -760, -480);
        full[1]["fullscreen_mode"] = json!(1);
        programs.dragged(&full.iter().collect::<Vec<_>>());
        assert!(arrange(&mut programs).is_empty());
        assert!(programs.dialogs().all(|(_, dialog)| dialog.aside.is_none()));
    }

    /// Its buttons are at its foot and its right.
    #[test]
    fn a_dialog_larger_than_its_pane_is_whole_on_the_screen() {
        let mut programs = Programs::default();
        programs.opened(&window(41, 7, "con", "home"), false);
        let mut large = window(51, 7, "floating_con", "home");
        large["rect"] = json!({ "x": 0, "y": 0, "width": 900, "height": 1040 });
        programs.opened(&large, false);
        for (x, there) in [(0.0, (0, 40)), (1285.0, (1020, 40))] {
            programs.stand("browser-1", front(vec![5], vec![standing(41, x, 635.0)]));
            arrange(&mut programs);
            assert_eq!(at(&programs, 51), Some(there));
        }
    }

    #[test]
    fn a_window_of_one_size_that_is_nobodys_dialog_stands_in_the_middle_of_a_tab() {
        let mut programs = Programs::default();
        programs.opened(&window(41, 7, "floating_con", "home"), false);
        programs.stand("browser-1", front(vec![5], vec![standing(41, 0.0, 1000.0)]));
        arrange(&mut programs);
        let (_, rect) = programs.seen(41).unwrap();
        assert_eq!(
            (rect.x, rect.y, rect.width, rect.height),
            (300, 480, 400, 200)
        );
        // What is seen of its tab is all the room there is.
        let room = programs.room(41, &strips()).unwrap();
        assert_eq!((room.x, room.y, room.width), (0, 80, 1000));
    }

    /// In the frame of an ordinary sandbox's, as sway 1.12 says it: `rect` begins under the title.
    fn in_a_frame(id: i64, kind: &str) -> Value {
        let mut framed = window(id, id, kind, "lab");
        framed["sandbox_engine"] = json!("dev.intentic.sandbox");
        framed["rect"] = json!({ "x": 0, "y": 27, "width": 406, "height": 203 });
        framed["deco_rect"] = json!({ "x": 0, "y": 0, "width": 406, "height": 27 });
        framed
    }

    #[test]
    fn a_window_in_a_frame_is_as_large_as_that_with_its_title() {
        let mut programs = Programs::default();
        programs.opened(&in_a_frame(41, "con"), false);
        programs.opened(&in_a_frame(42, "floating_con"), true);
        let windows = vec![standing(41, 0.0, 1000.0), standing(42, 1000.0, 800.0)];
        programs.stand("browser-1", front(vec![5, 6], windows));
        let commands = arrange(&mut programs);
        let own = "resize set 406 px 230 px, move absolute position 1197 px 465 px";
        assert!(commands.ends_with(own), "{commands}");
        // It fills its tab, whose room was all it was told.
        let mut told = in_a_frame(41, "floating_con");
        told["rect"] = json!({ "x": 0, "y": 107, "width": 1000, "height": 973 });
        let rect = Rect::of(&told).unwrap();
        programs.sized(41, (rect.width, rect.height), &strips());
        assert!(arrange(&mut programs).is_empty());
        assert_eq!((rect.x, rect.y), (0, 80));
    }

    #[test]
    fn a_window_that_does_not_fill_its_tab_is_told_again_and_then_stands_in_the_middle() {
        let mut programs = Programs::default();
        programs.opened(&window(41, 7, "con", "home"), false);
        programs.stand("browser-1", front(vec![5], vec![standing(41, 0.0, 1000.0)]));
        arrange(&mut programs);
        let at = |programs: &Programs| programs.seen(41).map(|(_, rect)| (rect.x, rect.y));
        let whole = "[con_id=41] resize set 1000 px 1000 px";

        programs.sized(41, (1000, 1000), &strips());
        assert!(arrange(&mut programs).is_empty(), "it fills it");
        programs.sized(41, (300, 400), &strips());
        // Told all of it from its corner, or sway would have it off the middle until it is looked at next.
        assert!(arrange(&mut programs).starts_with(whole));
        assert_eq!(at(&programs), Some((0, 80)));
        programs.sized(41, (300, 400), &strips());
        let commands = arrange(&mut programs);
        assert!(!commands.contains("resize set"), "it was told twice");
        assert_eq!(at(&programs), Some((350, 380)));
        programs.sized(41, (300, 400), &strips());
        assert!(arrange(&mut programs).is_empty(), "it is there");
        // It took another size by itself since, and then all of it.
        programs.sized(41, (500, 400), &strips());
        arrange(&mut programs);
        assert_eq!(at(&programs), Some((250, 380)));
        programs.sized(41, (1000, 1000), &strips());
        assert!(!arrange(&mut programs).contains("resize set"));
        assert_eq!(at(&programs), Some((0, 80)));
    }

    /// An answer to the size it opened with, come late: its foot is off the screen.
    #[test]
    fn a_window_larger_than_its_tab_is_told_again_and_then_left_at_its_corner() {
        let mut programs = Programs::default();
        programs.opened(&window(41, 7, "con", "home"), false);
        programs.stand("browser-1", front(vec![5], vec![standing(41, 0.0, 1000.0)]));
        arrange(&mut programs);
        programs.sized(41, (1000, 1078), &strips());
        let commands = arrange(&mut programs);
        assert!(
            commands.starts_with("[con_id=41] resize set 1000 px 1000 px"),
            "{commands:?}"
        );
        programs.sized(41, (1000, 1078), &strips());
        assert!(arrange(&mut programs).is_empty());
        assert_eq!(
            programs.seen(41).map(|(_, rect)| (rect.x, rect.y)),
            Some((0, 80))
        );
    }

    #[test]
    fn a_window_that_kept_its_size_is_told_the_next_room_whole() {
        let mut programs = Programs::default();
        programs.opened(&window(41, 7, "con", "home"), false);
        // One of its own size alone is in the middle anyhow, and told no other.
        programs.opened(&window(42, 8, "floating_con", "lab"), false);
        let small = |programs: &mut Programs| {
            for window in [41, 41, 42] {
                programs.sized(window, (300, 400), &strips());
                arrange(programs);
            }
        };
        let sizes = |programs: &mut Programs, width: f64| {
            let windows = vec![standing(41, 0.0, width), standing(42, width, 800.0)];
            programs.stand("browser-1", front(vec![5, 6], windows));
            arrange(programs)
                .split("; ")
                .filter_map(|command| {
                    let (id, steps) = command.split_once("] ")?;
                    let resize = steps
                        .split(", ")
                        .find(|step| step.starts_with("resize set "))?;
                    Some(format!("{id}] {resize}"))
                })
                .collect::<Vec<_>>()
        };
        let own = "[con_id=42] resize set 400 px 200 px";
        assert_eq!(
            sizes(&mut programs, 1000.0),
            ["[con_id=41] resize set 1000 px 1000 px", own]
        );
        small(&mut programs);
        assert_eq!(programs.seen(41).map(|(_, rect)| rect.x), Some(350));
        assert_eq!(
            sizes(&mut programs, 900.0),
            ["[con_id=41] resize set 900 px 1000 px"]
        );
        assert_eq!(programs.seen(41).map(|(_, rect)| rect.x), Some(0));
        // Out of sight and back, too.
        small(&mut programs);
        programs.stand("browser-1", front(vec![7], Vec::new()));
        arrange(&mut programs);
        assert_eq!(
            sizes(&mut programs, 900.0),
            ["[con_id=41] resize set 900 px 1000 px", own]
        );
    }

    /// The tab says whose a trusted one is. An ordinary sandbox's keeps the frame that says so, and a dialog its hairline.
    #[test]
    fn only_a_window_its_owner_trusts_stands_in_a_tab_without_a_frame() {
        let mut programs = Programs::default();
        let mut ordinary = window(42, 8, "con", "lab");
        ordinary["sandbox_engine"] = json!("dev.intentic.sandbox");
        programs.opened(&window(41, 7, "con", "home"), false);
        arrange(&mut programs);
        for (window, is_bare) in [
            (window(43, 9, "con", "home"), true),
            (window(51, 7, "floating_con", "home"), false),
            (ordinary, false),
        ] {
            programs.opened(&window, false).unwrap();
            let command = arrange(&mut programs);
            assert_eq!(command.contains(", border none"), is_bare, "{command}");
        }
    }

    #[test]
    fn a_sign_in_stands_over_the_tab_that_opened_it() {
        let mut programs = Programs::default();
        let mut popup = window(61, 3, "floating_con", "");
        popup["sandbox_engine"] = Value::Null;
        assert_eq!(programs.opened(&popup, false), None, "it is no sandbox's");
        let kind = Kind::OverTab {
            strip: "browser-1".into(),
            tab: 5,
        };
        assert!(programs.add(&popup, kind, None).is_some());
        programs.stand("browser-1", front(vec![5], Vec::new()));
        arrange(&mut programs);
        assert_eq!(programs.seen(61).map(|(_, rect)| rect.x), Some(760));
        programs.stand("browser-1", front(vec![6], Vec::new()));
        arrange(&mut programs);
        assert_eq!(programs.seen(61), None);
    }

    /// The app was started again, and each window has floated since the last run put it in its tab.
    /// Whichever tab is in front, and wherever the person has moved it to since.
    #[test]
    fn the_small_window_of_a_video_stands_in_a_corner_of_its_strip() {
        let mut programs = Programs::default();
        let mut small = window(51, 7, "floating_con", "home");
        small["sandbox_engine"] = json!("dev.intentic.browser");
        small["rect"] = json!({ "x": 700, "y": 300, "width": 480, "height": 270 });
        let strip = "browser-1".to_string();
        programs.add(&small, Kind::Small { strip }, None).unwrap();
        let said = arrange(&mut programs);
        assert!(said.contains("mark --add intentic-small-51"), "{said}");
        assert!(
            said.contains("move absolute position 1424 px 794 px"),
            "{said}"
        );
        assert!(!said.contains("resize"), "{said}");
        programs.stand("browser-1", front(vec![3], vec![standing(41, 0.0, 1920.0)]));
        assert_eq!(arrange(&mut programs), "", "another tab is no news to it");
        assert_eq!(programs.has_keys(51), None);
        assert_eq!(programs.tabs().count(), 0);
        assert!(!programs.gone(51), "it had no tab");
    }

    #[test]
    fn what_a_window_is_outlives_the_app() {
        let mut programs = Programs::default();
        let marked = |mut window: Value, mark: &str| {
            window["marks"] = json!([mark]);
            window
        };
        let tab = marked(window(41, 7, "floating_con", "home"), "intentic-tab-41");
        let over = marked(window(51, 7, "floating_con", "home"), "intentic-over-51-41");
        programs.opened(&over, false);
        programs.opened(&tab, false);
        let fixed = window(43, 9, "floating_con", "home");
        let mut first = Programs::default();
        first.opened(&fixed, false).unwrap();
        let said = arrange(&mut first);
        assert!(said.contains("mark --add intentic-tab-43-fixed"), "{said}");
        programs.opened(&marked(fixed, "intentic-tab-43-fixed"), false);
        assert_eq!(programs.get(41).unwrap().kind, Kind::Tab { fixed: false });
        assert_eq!(programs.get(43).unwrap().kind, Kind::Tab { fixed: true });
        assert_eq!(programs.get(51).unwrap().kind, Kind::OverWindow(41));
    }

    #[test]
    fn a_window_is_called_by_the_first_name_that_says_anything() {
        assert_eq!(called(&json!({ "name": " ", "app_id": "doom" })), "doom");
        assert_eq!(called(&json!({ "name": "x".repeat(300) })).len(), 200);
        assert_eq!(called(&json!({})), "");
    }
}
