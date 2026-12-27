//! THE WINDOWS THAT STAND IN TABS, put there by sway (2026-12-26). The browser says which tab is in front and what room it has
//! (browser/programs.rs); here each window is put over that room, or on a workspace nobody ever sees. A dialog has no tab: it
//! stands over the window it is of, and is out of sight with it. So does a sign-in a page opens, over the tab of that page.
//!
//! Which windows are dialogs is sway's own word, given as one opens: it floats what has a parent or can have one size alone.
//! That is kept with the window by a mark, since every window put in a tab floats from then on.
//!
//! One that does not fill its tab's room stands in the middle of it, on the wallpaper. Sway puts it there itself while the
//! window never takes another size, and leaves it in the corner once it does, saying nothing: so its size is looked at a
//! little after it was told one. The first time it is told again, since an answer to an older size, come late, undoes the
//! newer (both seen on jurek with sway 1.12, 2026-12-27).
//!
//! Pure: places.rs hears sway and says to it what this decides.

use crate::seams::Standing;
use intentic_sway_ipc::{sandbox_tier, Tier};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};

/// The workspace of what is out of sight, which nothing goes to.
pub(super) const APART: &str = "99:Out of sight";

const IN_TAB: &str = "intentic-tab-";
/// The end of the mark of one that can have one size alone.
const FIXED: &str = "-fixed";
const OVER: &str = "intentic-over-";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Rect {
    pub x: i64,
    pub y: i64,
    pub width: i64,
    pub height: i64,
}

impl Rect {
    pub fn of(window: &Value) -> Option<Self> {
        let side = |side: &str| window["rect"][side].as_i64();
        Some(Rect {
            x: side("x")?,
            y: side("y")?,
            width: side("width")?,
            height: side("height")?,
        })
    }

    /// One this large in the middle of it, or as large as it is.
    fn middle(self, (width, height): (i64, i64)) -> Self {
        let (width, height) = (width.min(self.width), height.min(self.height));
        Rect {
            x: self.x + (self.width - width) / 2,
            y: self.y + (self.height - height) / 2,
            width,
            height,
        }
    }

    pub fn has(self, (x, y): (f64, f64)) -> bool {
        let within = |at: f64, from: i64, size: i64| at >= from as f64 && at < (from + size) as f64;
        within(x, self.x, self.width) && within(y, self.y, self.height)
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
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Known {
    pub kind: Kind,
    pub title: String,
    pub pid: i64,
    /// The sandbox it is of, by the name `ic` has for that.
    pub slug: Option<String>,
    /// As large as it came.
    size: (i64, i64),
    /// It was told a second time to fill its tab's room.
    twice: bool,
    /// As large as it stayed though it was.
    keeps: Option<(i64, i64)>,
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

/// Where a window is put: on this workspace, there.
type Put = (String, Rect);

#[derive(Debug, Default)]
pub(super) struct Programs {
    known: BTreeMap<i64, Known>,
    /// The tabs in front on each strip, and the windows that stand in them.
    fronts: HashMap<String, (Vec<u32>, Vec<Standing>)>,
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

    /// `window` of a sandbox's opened, or was there before this app was: what it is, and the command that keeps it so. None
    /// for one known already.
    pub fn opened(&mut self, window: &Value) -> Option<String> {
        let slug = slug_of(window)?;
        let id = window["id"].as_i64()?;
        let pid = window["pid"].as_i64()?;
        let marks = window["marks"].as_array().into_iter().flatten();
        let marks: Vec<&str> = marks.filter_map(Value::as_str).collect();
        let over = marks.iter().find_map(|mark| {
            let (own, of) = mark.strip_prefix(OVER)?.split_once('-')?;
            (own == id.to_string()).then(|| of.parse().ok()).flatten()
        });
        let in_tab = marks.iter().find(|mark| mark.starts_with(IN_TAB));
        let floats = window["type"] == "floating_con";
        let kind = match (over, in_tab) {
            (Some(of), _) => Kind::OverWindow(of),
            // Every one of them floats by now, whatever it did as it opened.
            (None, Some(mark)) => Kind::Tab {
                fixed: mark.ends_with(FIXED),
            },
            (None, None) if !floats => Kind::Tab { fixed: false },
            (None, None) => match self.owner(pid, &slug) {
                Some(of) => Kind::OverWindow(of),
                None => Kind::Tab { fixed: true },
            },
        };
        self.add(window, kind, Some(slug))
    }

    /// `window`, one of the app's own or of the browser's engine, is `kind`.
    pub fn add(&mut self, window: &Value, kind: Kind, slug: Option<String>) -> Option<String> {
        let id = window["id"].as_i64()?;
        if self.known.contains_key(&id) {
            return None;
        }
        let mark = match &kind {
            Kind::Tab { fixed } => format!("{IN_TAB}{id}{}", if *fixed { FIXED } else { "" }),
            Kind::OverWindow(of) => format!("{OVER}{id}-{of}"),
            Kind::OverTab { .. } => format!("{OVER}{id}"),
        };
        let rect = Rect::of(window)?;
        self.known.insert(
            id,
            Known {
                kind,
                title: called(window),
                pid: window["pid"].as_i64()?,
                slug,
                size: (rect.width, rect.height),
                twice: false,
                keeps: None,
            },
        );
        // The tab says whose it is, so a hairline in it is one more line. What the owner does not trust keeps its frame.
        let is_trusted = sandbox_tier(window) == Some(Tier::Trusted);
        let bare = is_trusted && mark.starts_with(IN_TAB);
        let border = if bare { ", border none" } else { "" };
        Some(format!("[con_id={id}] mark --add {mark}{border}"))
    }

    /// The window a dialog of process `pid`, or else of sandbox `slug`, stands over: the one of its last used.
    fn owner(&self, pid: i64, slug: &str) -> Option<i64> {
        let used = |window: &i64| self.had_keys.iter().position(|had| had == window);
        let last = |is_its: &dyn Fn(&Known) -> bool| {
            let its = self.tabs().filter(|(_, known)| is_its(known));
            its.map(|(window, _)| window).max_by_key(used)
        };
        last(&|known| known.pid == pid)
            .or_else(|| last(&|known| known.slug.as_deref() == Some(slug)))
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
            Kind::OverTab { .. } => return None,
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
        self.had_keys.retain(|had| *had != window);
        for known in self.known.values_mut() {
            if known.kind == Kind::OverWindow(window) {
                known.kind = Kind::Tab { fixed: true };
            }
        }
        let gone = self.known.remove(&window);
        gone.is_some_and(|gone| matches!(gone.kind, Kind::Tab { .. }))
    }

    /// These tabs are in front on the strip of `label`, and these windows stand in them.
    pub fn stand(&mut self, label: &str, tabs: Vec<u32>, windows: Vec<Standing>) {
        self.fronts.insert(label.to_string(), (tabs, windows));
    }

    /// The place on the screens of the tab `window` stands in, all of which it may not fill.
    pub fn room(&self, window: i64, strips: &[Strip]) -> Option<Put> {
        strips.iter().find_map(|strip| {
            let (_, windows) = self.fronts.get(&strip.label)?;
            let at = windows.iter().find(|standing| standing.window == window)?;
            let rect = Rect {
                x: strip.rect.x + at.x.round() as i64,
                y: strip.rect.y + at.y.round() as i64,
                width: at.width.round() as i64,
                height: at.height.round() as i64,
            };
            Some((strip.workspace.clone(), rect))
        })
    }

    /// Where `window` is to be, with `strips` as they are.
    fn place(&self, window: i64, strips: &[Strip]) -> Option<Put> {
        let known = self.known.get(&window)?;
        match &known.kind {
            Kind::Tab { fixed } => {
                let (workspace, room) = self.room(window, strips)?;
                let size = if *fixed {
                    Some(known.size)
                } else {
                    known.keeps
                };
                Some((workspace, size.map_or(room, |size| room.middle(size))))
            }
            Kind::OverWindow(of) => {
                let (workspace, rect) = self.place(*of, strips)?;
                Some((workspace, rect.middle(known.size)))
            }
            Kind::OverTab { strip: label, tab } => {
                let strip = strips.iter().find(|strip| strip.label == *label)?;
                let (tabs, _) = self.fronts.get(label)?;
                let is_front = tabs.contains(tab);
                is_front.then(|| (strip.workspace.clone(), strip.rect.middle(known.size)))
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
        let (_, room) = self.room(window, strips)?;
        let room = if fixed { room.middle(known.size) } else { room };
        Some((room.width, room.height))
    }

    /// `window` is seen to be of `size` now. One of another than its tab's room is told that again, and after that stays as it is,
    /// in the middle of what it leaves free.
    pub fn sized(&mut self, window: i64, size: (i64, i64), strips: &[Strip]) {
        let room = self.room(window, strips).map(|(_, room)| room);
        let (Some(room), Some(known)) = (room, self.known.get_mut(&window)) else {
            return;
        };
        if known.kind != (Kind::Tab { fixed: false }) {
            return;
        }
        let leaves_room = size.0 < room.width || size.1 < room.height;
        known.keeps = (leaves_room && known.twice).then_some(size);
        if size != (room.width, room.height) && !known.twice {
            known.twice = true;
            self.again.insert(window);
        }
    }

    /// What sway is to do for every window to be where it should: each command by itself, the ones over others last.
    pub fn commands(&mut self, strips: &[Strip]) -> Vec<String> {
        let is_over = |known: &Known| !matches!(known.kind, Kind::Tab { .. });
        let mut windows: Vec<(bool, i64)> = self
            .known
            .iter()
            .map(|(window, known)| (is_over(known), *window))
            .collect();
        windows.sort_unstable();
        let mut commands = Vec::new();
        for (_, window) in windows {
            let size = self.size_for(window, strips);
            let is_new = self.told.get(&window).copied() != size;
            if is_new {
                if let Some(known) = self.known.get_mut(&window) {
                    (known.twice, known.keeps) = (false, None);
                }
            }
            let again = self.again.remove(&window);
            let to = self.place(window, strips);
            if !is_new && !again && self.put.get(&window) == Some(&to) {
                continue;
            }
            let on = format!("[con_id={window}]");
            match &to {
                None => commands.push(format!("{on} move container to workspace \"{APART}\"")),
                Some((workspace, rect)) => {
                    let Rect { x, y, .. } = rect;
                    commands.push(format!(
                        "{on} floating enable, sticky disable, move container to workspace \"{workspace}\""
                    ));
                    // One that fills the screen is as large as that until it does not.
                    if let Some((width, height)) = size.filter(|_| is_new || again) {
                        commands.push(format!("{on} resize set {width} px {height} px"));
                    }
                    commands.push(format!("{on} move absolute position {x} px {y} px"));
                }
            }
            match size {
                Some(size) => self.told.insert(window, size),
                None => self.told.remove(&window),
            };
            self.put.insert(window, to);
        }
        commands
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
        front.is_some_and(|(_, windows)| windows.iter().any(|at| at.window == window))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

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
        Standing {
            window,
            x,
            y: 80.0,
            width,
            height: 1000.0,
        }
    }

    #[test]
    fn a_program_is_over_its_tabs_room_and_out_of_sight_behind_another() {
        let mut programs = Programs::default();
        assert_eq!(
            programs.opened(&window(41, 7, "con", "home")).as_deref(),
            Some("[con_id=41] mark --add intentic-tab-41, border none")
        );
        assert_eq!(
            programs.opened(&window(41, 7, "con", "home")),
            None,
            "known"
        );
        assert_eq!(
            programs.commands(&strips()),
            ["[con_id=41] move container to workspace \"99:Out of sight\""]
        );
        programs.stand("browser-2", vec![5], vec![standing(41, 0.0, 1920.0)]);
        assert_eq!(
            programs.commands(&strips()),
            [
                "[con_id=41] floating enable, sticky disable, move container to workspace \"2:Intentic Browser\"",
                "[con_id=41] resize set 1920 px 1000 px",
                "[con_id=41] move absolute position 1920 px 80 px",
            ]
        );
        assert!(programs.commands(&strips()).is_empty(), "it is there");
        assert_eq!(programs.seen(41).map(|(_, rect)| rect.x), Some(1920));
        programs.stand("browser-2", vec![6], Vec::new());
        assert_eq!(programs.commands(&strips()).len(), 1);
        assert_eq!(programs.seen(41), None);
        assert!(programs.gone(41) && !programs.gone(41));
    }

    #[test]
    fn a_dialog_stands_over_the_window_it_is_of_and_goes_with_it() {
        let mut programs = Programs::default();
        programs.opened(&window(41, 7, "con", "home"));
        programs.opened(&window(42, 8, "con", "home"));
        programs.opened(&window(43, 9, "con", "lab"));
        programs.has_keys(42);
        // By its process, and by its sandbox where that has none: the one used last.
        programs.opened(&window(51, 7, "floating_con", "home"));
        programs.opened(&window(52, 99, "floating_con", "home"));
        let kind = |programs: &Programs, id: i64| programs.get(id).unwrap().kind.clone();
        assert_eq!(kind(&programs, 51), Kind::OverWindow(41));
        assert_eq!(kind(&programs, 52), Kind::OverWindow(42));
        assert_eq!(programs.typed_in(41), 51);
        programs.stand("browser-1", vec![5], vec![standing(41, 0.0, 1000.0)]);
        let commands = programs.commands(&strips());
        let at = |command: &str| commands.iter().position(|own| own == command);
        // In the middle of it, after it, and as large as it came.
        assert!(
            at("[con_id=51] move absolute position 300 px 480 px")
                > at("[con_id=41] move absolute position 0 px 80 px")
        );
        assert!(!commands
            .iter()
            .any(|own| own.starts_with("[con_id=51] resize")));
        assert_eq!(programs.has_keys(51), Some(41), "the person is at that tab");
        programs.stand("browser-1", vec![6], Vec::new());
        assert_eq!(programs.commands(&strips()).len(), 2);
        // One that is left without its window has a tab.
        assert!(programs.gone(41));
        assert_eq!(kind(&programs, 51), Kind::Tab { fixed: true });
    }

    #[test]
    fn a_window_of_one_size_that_is_nobodys_dialog_stands_in_the_middle_of_a_tab() {
        let mut programs = Programs::default();
        programs.opened(&window(41, 7, "floating_con", "home"));
        programs.stand("browser-1", vec![5], vec![standing(41, 0.0, 1000.0)]);
        programs.commands(&strips());
        let (_, rect) = programs.seen(41).unwrap();
        assert_eq!(
            (rect.x, rect.y, rect.width, rect.height),
            (300, 480, 400, 200)
        );
        // What is seen of its tab is all the room there is.
        let (_, room) = programs.room(41, &strips()).unwrap();
        assert_eq!((room.x, room.y, room.width), (0, 80, 1000));
    }

    #[test]
    fn a_window_that_does_not_fill_its_tab_is_told_again_and_then_stands_in_the_middle() {
        let mut programs = Programs::default();
        programs.opened(&window(41, 7, "con", "home"));
        programs.stand("browser-1", vec![5], vec![standing(41, 0.0, 1000.0)]);
        programs.commands(&strips());
        let resize = |commands: &[String]| {
            let resize = commands.iter().find(|own| own.contains("resize set"));
            resize.cloned()
        };
        let at = |programs: &Programs| programs.seen(41).map(|(_, rect)| (rect.x, rect.y));
        let whole = "[con_id=41] resize set 1000 px 1000 px";

        programs.sized(41, (1000, 1000), &strips());
        assert!(programs.commands(&strips()).is_empty(), "it fills it");
        programs.sized(41, (300, 400), &strips());
        // Told all of it from its corner, or sway would have it off the middle until it is looked at next.
        assert_eq!(
            resize(&programs.commands(&strips())).as_deref(),
            Some(whole)
        );
        assert_eq!(at(&programs), Some((0, 80)));
        programs.sized(41, (300, 400), &strips());
        let commands = programs.commands(&strips());
        assert_eq!(resize(&commands), None, "it was told twice");
        assert_eq!(at(&programs), Some((350, 380)));
        programs.sized(41, (300, 400), &strips());
        assert!(programs.commands(&strips()).is_empty(), "it is there");
        // It took another size by itself since, and then all of it.
        programs.sized(41, (500, 400), &strips());
        programs.commands(&strips());
        assert_eq!(at(&programs), Some((250, 380)));
        programs.sized(41, (1000, 1000), &strips());
        assert_eq!(resize(&programs.commands(&strips())), None);
        assert_eq!(at(&programs), Some((0, 80)));
    }

    /// An answer to the size it opened with, come late: its foot is off the screen.
    #[test]
    fn a_window_larger_than_its_tab_is_told_again_and_then_left_at_its_corner() {
        let mut programs = Programs::default();
        programs.opened(&window(41, 7, "con", "home"));
        programs.stand("browser-1", vec![5], vec![standing(41, 0.0, 1000.0)]);
        programs.commands(&strips());
        programs.sized(41, (1000, 1078), &strips());
        let commands = programs.commands(&strips());
        assert!(
            commands.contains(&"[con_id=41] resize set 1000 px 1000 px".to_string()),
            "{commands:?}"
        );
        programs.sized(41, (1000, 1078), &strips());
        assert!(programs.commands(&strips()).is_empty());
        assert_eq!(
            programs.seen(41).map(|(_, rect)| (rect.x, rect.y)),
            Some((0, 80))
        );
    }

    #[test]
    fn a_window_that_kept_its_size_is_told_the_next_room_whole() {
        let mut programs = Programs::default();
        programs.opened(&window(41, 7, "con", "home"));
        // One of its own size alone is in the middle anyhow, and told no other.
        programs.opened(&window(42, 8, "floating_con", "lab"));
        let small = |programs: &mut Programs| {
            for window in [41, 41, 42] {
                programs.sized(window, (300, 400), &strips());
                programs.commands(&strips());
            }
        };
        let sizes = |programs: &mut Programs, width: f64| {
            let windows = vec![standing(41, 0.0, width), standing(42, width, 800.0)];
            programs.stand("browser-1", vec![5, 6], windows);
            let commands = programs.commands(&strips());
            let told = commands.into_iter().filter(|own| own.contains("resize"));
            told.collect::<Vec<_>>()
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
        programs.stand("browser-1", vec![7], Vec::new());
        programs.commands(&strips());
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
        programs.opened(&window(41, 7, "con", "home"));
        for (window, is_bare) in [
            (window(43, 9, "con", "home"), true),
            (window(51, 7, "floating_con", "home"), false),
            (ordinary, false),
        ] {
            let command = programs.opened(&window).unwrap();
            assert_eq!(command.ends_with(", border none"), is_bare, "{command}");
        }
    }

    #[test]
    fn a_sign_in_stands_over_the_tab_that_opened_it() {
        let mut programs = Programs::default();
        let mut popup = window(61, 3, "floating_con", "");
        popup["sandbox_engine"] = Value::Null;
        assert_eq!(programs.opened(&popup), None, "it is no sandbox's");
        let kind = Kind::OverTab {
            strip: "browser-1".into(),
            tab: 5,
        };
        assert!(programs.add(&popup, kind, None).is_some());
        programs.stand("browser-1", vec![5], Vec::new());
        programs.commands(&strips());
        assert_eq!(programs.seen(61).map(|(_, rect)| rect.x), Some(760));
        programs.stand("browser-1", vec![6], Vec::new());
        programs.commands(&strips());
        assert_eq!(programs.seen(61), None);
    }

    /// The app was started again, and each window has floated since the last run put it in its tab.
    #[test]
    fn what_a_window_is_outlives_the_app() {
        let mut programs = Programs::default();
        let marked = |mut window: Value, mark: &str| {
            window["marks"] = json!([mark]);
            window
        };
        let tab = marked(window(41, 7, "floating_con", "home"), "intentic-tab-41");
        let over = marked(window(51, 7, "floating_con", "home"), "intentic-over-51-41");
        programs.opened(&over);
        programs.opened(&tab);
        let fixed = window(43, 9, "floating_con", "home");
        let said = Programs::default().opened(&fixed).unwrap();
        assert!(said.contains("mark --add intentic-tab-43-fixed"), "{said}");
        programs.opened(&marked(fixed, "intentic-tab-43-fixed"));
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
