//! THE WINDOWS, and the pages in each. A window is filled by a page of the app's own, the strip and all that hangs from
//! it, and holds the web's pages as views beside it, of which one is seen, or two or three side by side.
//!
//! A web page lies over the window's own, in the place left for it, and takes every press there. While something of the
//! window's own hangs over it (a menu, a question), it is the other way round: the window's own page lies on top, seen
//! through wherever it draws nothing, and only as far down as what hangs reaches.

use crate::client::{self, Shut};
use crate::fetches;
use crate::prints;
use crate::profiles;
use crate::shades;
use crate::ui::{later, on_ui};
use crate::wire::{Area, Pane, Place, Profile, Step, Word, say};
use cef::*;
use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::{LazyLock, PoisonError, RwLock};

/// Whose browser one of the engine's is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Who {
    /// The page the app knows by this number.
    Page(u32),
    /// A window with a size of its own, opened by that page: a sign-in, most often.
    Popup(u32),
    /// A window's own page.
    Window(String),
    /// The app closed the page it was, which may be another by now: nothing it says on its way out is that one's.
    Gone,
}

static WHO: LazyLock<RwLock<HashMap<i32, Who>>> = LazyLock::new(RwLock::default);

/// Whose the browser is that the engine numbers `browser`, on any thread.
pub fn who(browser: i32) -> Option<Who> {
    WHO.read()
        .unwrap_or_else(PoisonError::into_inner)
        .get(&browser)
        .cloned()
}

/// Every browser there is.
pub fn everyone() -> Vec<(i32, Who)> {
    let who = WHO.read().unwrap_or_else(PoisonError::into_inner);
    who.iter()
        .map(|(browser, whose)| (*browser, whose.clone()))
        .collect()
}

pub fn born(browser: i32, whose: Who) {
    WHO.write()
        .unwrap_or_else(PoisonError::into_inner)
        .insert(browser, whose);
}

fn gone(browser: i32) {
    born(browser, Who::Gone);
}

pub fn died(browser: i32) {
    WHO.write()
        .unwrap_or_else(PoisonError::into_inner)
        .remove(&browser);
}

#[derive(Default)]
struct Laid {
    panes: Vec<Pane>,
    keep: Vec<u32>,
    cuts: Vec<Area>,
}

struct Held {
    window: Window,
    /// Everything in the window, laid by [`lay`].
    all: Panel,
    /// What shows behind a page while its native view catches up with a resize. Kept separate from the page's own
    /// default background, which a site with no stylesheet still needs to be white.
    ground: u32,
    /// What holds the window's own page: down to the end of the window, or only as far as something hangs.
    over: Panel,
    /// Longer than that by as much as it leaves out, so the page in it stays as large as the window.
    whole: Panel,
    own: Option<BrowserView>,
    /// Its own page's address, and how far that came.
    url: String,
    came: Came,
    laid: Laid,
    /// A page fills the whole screen, as it asked to.
    full: Option<u32>,
    /// Whatever page is in front does, as the person asked with F11.
    bare: bool,
    /// The page the keyboard was given to while it was not to be seen: it has it once it is.
    awaited: Option<u32>,
    drag: Vec<DraggableRegion>,
}

impl Held {
    /// Whether the window is over the whole screen: for a page that fills it, or for the person.
    fn is_spread(&self) -> bool {
        self.full.is_some() || self.bare
    }
}

/// How far a window's own page came.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd)]
enum Came {
    /// Nothing of it is there: what would be drawn is white, in a window that may well be dark.
    Nowhere,
    /// There to be drawn.
    Begun,
    /// There to be told something.
    Loaded,
}

type Then = Box<dyn FnOnce(&Browser)>;

struct Sheet {
    window: String,
    profile: Profile,
    /// The one site it may be on, for a page that is never to be on another.
    keeps: Option<String>,
    /// The site it stays on until a person sends it to another (`Hold`).
    held: Option<String>,
    /// It was sent somewhere: until then nothing of it is worth saying.
    went: bool,
    view: Option<BrowserView>,
    /// What holds it, the window's size: the place left for the page is what its insets leave.
    holds: Option<Panel>,
    /// What to do once its browser is there.
    then: Vec<Then>,
}

#[derive(Default)]
struct Shell {
    windows: HashMap<String, Held>,
    pages: HashMap<u32, Sheet>,
    /// What each window's own page is told once it is there.
    told: HashMap<String, Vec<Then>>,
    /// The windows shown before they were made.
    shown: Vec<String>,
    /// What holds each page the app closed while it was fetching something, by its browser.
    fetching: HashMap<i32, Panel>,
    ending: bool,
}

thread_local! {
    static SHELL: RefCell<Shell> = RefCell::default();
}

/// Never held while the engine is called: it calls back at once.
fn shell<T>(work: impl FnOnce(&mut Shell) -> T) -> T {
    SHELL.with_borrow_mut(work)
}

/// What is left free on each side: a panel fills what is in it with all but this of itself, whatever bounds that was
/// given.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
struct Margins {
    top: i32,
    left: i32,
    bottom: i32,
    right: i32,
}

impl Margins {
    fn below(bottom: i32) -> Self {
        Self {
            bottom,
            ..Self::default()
        }
    }
}

/// The margins of the page in its window, the same whatever size that has since. Pure.
fn placed(place: &Place) -> Margins {
    let round = |value: f64| (value.round() as i32).max(0);
    let Area {
        x,
        y,
        width,
        height,
    } = place.area;
    Margins {
        top: round(y),
        left: round(x),
        bottom: round(place.tall - y - height),
        right: round(place.viewport - x - width),
    }
}

/// The shade under what hangs, which is drawn below where it ends.
const SHADE: i32 = 40;

/// How much of the foot of a window this `tall` its own page leaves the web page while `cuts` of it hang over that: all
/// below the lowest of them. Nothing where something of its own is beside the page too, another pane say. Pure.
fn left(page: Margins, cuts: &[Area], tall: i32) -> i32 {
    if (page.left, page.right, page.bottom) != (0, 0, 0) {
        return 0;
    }
    let ends = cuts.iter().map(|cut| (cut.y + cut.height).ceil() as i32);
    let ends = ends.max().map_or(0, |end| end + SHADE);
    (tall - ends.max(page.top)).max(0)
}

/* LAYING. */

/// Where something of a window's lies in it.
#[derive(Clone, Copy)]
enum At {
    /// The window's own page, which the window leaves room for by itself.
    Own,
    /// As it lies already, until what comes in its place is there.
    Still,
    There(Margins),
}

/// Everything in `window` where it is to be, the lowest first.
fn lay(window: &str) {
    let Some((all, over, whole, layers, foot, hidden, is_begun)) = shell(|shell| {
        let held = shell.windows.get(window)?;
        let page = |id: u32| {
            let sheet = shell.pages.get(&id)?;
            (sheet.window == window)
                .then(|| sheet.holds.clone())
                .flatten()
        };
        let Laid { panes, keep, cuts } = &held.laid;
        let own = (held.over.clone(), At::Own);
        let mut shown = Vec::new();
        let mut layers = Vec::new();
        let mut foot = 0;
        if let Some((id, holds)) = held.full.and_then(|id| Some((id, page(id)?))) {
            shown.push(id);
            layers.extend([own, (holds, At::There(Margins::default()))]);
        } else {
            let at = |pane: &Pane| {
                let at = placed(&pane.place);
                // What hangs from the strip is not to be seen without it.
                if held.bare && cuts.is_empty() {
                    Margins { top: 0, ..at }
                } else {
                    at
                }
            };
            let mut lay_page = |id: u32, at: At| {
                let holds = page(id)?;
                shown.push(id);
                Some((holds, at))
            };
            let (over, panes): (Vec<&Pane>, Vec<&Pane>) =
                panes.iter().partition(|pane| pane.over && pane.seen);
            // One that has not drawn yet lies under everything, and draws.
            for pane in panes.iter().filter(|pane| !pane.seen) {
                layers.extend(lay_page(pane.page, At::There(at(pane))));
            }
            let mut seen = Vec::new();
            for pane in panes.iter().filter(|pane| pane.seen) {
                seen.extend(lay_page(pane.page, At::There(at(pane))));
            }
            // Over those: what was there before is seen until all of them are.
            for id in keep {
                seen.extend(lay_page(*id, At::Still));
            }
            // What is pressed beside one of those is the window's own page's to hear, which puts it away.
            let is_covered = !over.is_empty();
            let over: Vec<_> = over
                .into_iter()
                .filter_map(|pane| lay_page(pane.page, At::There(at(pane))))
                .collect();
            if seen.is_empty() || cuts.is_empty() {
                layers.push(own);
                layers.extend(seen);
            } else {
                if let ([(_, At::There(at))], false) = (seen.as_slice(), is_covered) {
                    foot = left(*at, cuts, held.all.bounds().height);
                }
                layers.extend(seen);
                layers.push(own);
            }
            layers.extend(over);
        }
        let hidden: Vec<Panel> = shell
            .pages
            .iter()
            .filter(|(id, sheet)| sheet.window == window && !shown.contains(id))
            .filter_map(|(_, sheet)| sheet.holds.clone())
            .collect();
        let (all, over) = (held.all.clone(), held.over.clone());
        let is_begun = held.came >= Came::Begun;
        Some((
            all,
            over,
            held.whole.clone(),
            layers,
            foot,
            hidden,
            is_begun,
        ))
    }) else {
        return;
    };
    for holds in hidden {
        see(&holds, false);
    }
    inset(&over, Margins::below(foot));
    inset(&whole, Margins::below(-foot));
    // The pages out of sight come first, wherever they stand among themselves.
    let first = all.child_view_count().saturating_sub(layers.len());
    // The highest first: what is moved up past them leaves the ones already in their places there.
    for (at, (holds, lies)) in layers.into_iter().enumerate().rev() {
        if let At::There(margins) = lies {
            inset(&holds, margins);
        }
        let view = &mut View::from(&holds);
        let at = i32::try_from(first + at).unwrap_or(0);
        let is_there = all
            .child_view_at(at)
            .is_some_and(|mut there| view.is_same(Some(&mut there)) == 1);
        if !is_there {
            all.reorder_child_view(Some(view), at);
        }
        see(&holds, is_begun || !matches!(lies, At::Own));
    }
    if let Some(awaited) = shell(|shell| shell.windows.get_mut(window)?.awaited.take()) {
        keys_to(awaited);
    }
}

fn see(panel: &Panel, on: bool) {
    if (panel.is_visible() == 1) != on {
        panel.set_visible(i32::from(on));
    }
}

fn inset(panel: &Panel, margins: Margins) {
    let is = panel.insets();
    let is = Margins {
        top: is.top,
        left: is.left,
        bottom: is.bottom,
        right: is.right,
    };
    if is != margins {
        let Margins {
            top,
            left,
            bottom,
            right,
        } = margins;
        panel.set_insets(Some(&Insets {
            top,
            left,
            bottom,
            right,
        }));
    }
}

/// The same a moment from now: a view is laid before its page exists, and nothing lays it again once it does.
fn lay_soon(window: &str) {
    let window = window.to_string();
    on_ui(move || lay(&window));
}

pub fn laid(window: &str, panes: Vec<Pane>, keep: Vec<u32>, cuts: Vec<Area>) {
    let left = shell(|shell| {
        let held = shell.windows.get_mut(window)?;
        // One that is not in front any more would lie over whatever is.
        let left = held
            .full
            .take_if(|full| panes.iter().all(|pane| pane.page != *full));
        held.laid = Laid { panes, keep, cuts };
        Some(left)
    });
    let Some(left) = left else {
        return;
    };
    if let Some(left) = left {
        unfill(left);
        spread(window);
    }
    lay(window);
}

/// A page takes the whole screen, or gives it back.
pub fn fill(page: u32, on: bool) {
    let found = shell(|shell| {
        let window = shell.pages.get(&page)?.window.clone();
        let held = shell.windows.get_mut(&window)?;
        // One told to give it back says so later, when another may have it.
        if !on && held.full != Some(page) {
            return None;
        }
        let before = std::mem::replace(&mut held.full, on.then_some(page));
        Some((window, before.filter(|before| *before != page)))
    });
    if let Some((window, before)) = found {
        before.into_iter().for_each(unfill);
        spread(&window);
        lay(&window);
    }
}

/// Tells `page` that it fills the screen no longer, which it goes by until it hears otherwise.
fn unfill(page: u32) {
    with_page(page, |browser| {
        if let Some(host) = browser.host() {
            host.exit_fullscreen(1);
        }
    });
}

/// Window `label` over the whole screen for as long as anything in it asks for that.
fn spread(label: &str) {
    let found = shell(|shell| {
        let held = shell.windows.get(label)?;
        Some((held.window.clone(), held.is_spread()))
    });
    if let Some((window, on)) = found {
        window.set_fullscreen(i32::from(on));
    }
}

/// The window `whose` is in.
fn window_of(shell: &Shell, whose: &Who) -> Option<String> {
    match whose {
        Who::Page(id) => Some(shell.pages.get(id)?.window.clone()),
        Who::Window(label) => Some(label.clone()),
        Who::Popup(_) | Who::Gone => None,
    }
}

/// Files are dragged over `whose`: what its window's own page does about it is that page's.
pub fn files_over(whose: &Who) {
    if let Some(label) = shell(|shell| window_of(shell, whose)) {
        with_own(&label, |browser| {
            if let Some(frame) = browser.main_frame() {
                frame.execute_java_script(
                    Some(&CefString::from("window.__INTENTIC_FILES_OVER__?.();")),
                    None,
                    0,
                );
            }
        });
    }
}

/// The window of `whose` over the whole screen with only its page to be seen, or as it was before.
pub fn bare(whose: &Who) {
    let found = shell(|shell| {
        let label = window_of(shell, whose)?;
        let held = shell.windows.get_mut(&label)?;
        held.bare = !held.bare;
        Some(label)
    });
    if let Some(label) = found {
        spread(&label);
        lay(&label);
    }
}

/// Whether `url` is an address page `id` may be on.
pub fn stays(id: u32, url: &str) -> bool {
    shell(|shell| {
        let keeps = shell
            .pages
            .get(&id)
            .and_then(|sheet| sheet.keeps.as_deref());
        keeps.is_none_or(|site| is_on(site, url))
    })
}

/// Whether page `id` is the app's own, on a file of this computer.
pub fn is_file(id: u32) -> bool {
    shell(|shell| {
        let sheet = shell.pages.get(&id);
        sheet.is_some_and(|sheet| profiles::has_own(sheet.profile))
    })
}

/// Whether `url` is on `site`, an origin; what a page is made on is on any. Pure.
fn is_on(site: &str, url: &str) -> bool {
    url.starts_with("about:")
        || url
            .strip_prefix(site)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with(['/', '?', '#']))
}

/// Page `id` stays on `site` from now on, or goes where it likes.
pub fn hold(id: u32, site: Option<String>) {
    shell(|shell| {
        if let Some(sheet) = shell.pages.get_mut(&id) {
            sheet.held = site;
        }
    });
}

/// Whether a link pressed in page `id` to `url` leaves the site that stays on.
pub fn leaves(id: u32, url: &str) -> bool {
    shell(|shell| {
        let held = shell.pages.get(&id).and_then(|sheet| sheet.held.as_deref());
        held.is_some_and(|site| goes_out(site, url))
    })
}

/// Whether `url` is of another host than `site` and those under it, and does not name it as where to come back to. Pure.
fn goes_out(site: &str, url: &str) -> bool {
    let Some((_, rest)) = url
        .split_once("://")
        .filter(|(scheme, _)| matches!(*scheme, "http" | "https"))
    else {
        return false;
    };
    let host = rest.split(['/', '?', '#']).next().unwrap_or_default();
    let host = host.rsplit('@').next().unwrap_or_default();
    // An address of the sixth version has colons of its own, inside its brackets.
    let port = host.rfind(':').filter(|at| !host[*at..].contains(']'));
    let host = &host[..port.unwrap_or(host.len())];
    let is_there = host
        .strip_suffix(site)
        .is_some_and(|under| under.is_empty() || under.ends_with('.'));
    let comes_back = url
        .split_once('?')
        .is_some_and(|(_, asked)| asked.contains(site));
    !is_there && !comes_back
}

/// Whether page `id` is a sandbox's, which has keys of its own.
pub fn is_workspace(id: u32) -> bool {
    shell(|shell| {
        let sheet = shell.pages.get(&id);
        sheet.is_some_and(|sheet| sheet.profile == Profile::Workspace)
    })
}

pub fn is_full(page: u32) -> bool {
    shell(|shell| shell.windows.values().any(|held| held.full == Some(page)))
}

/* THE WINDOWS. */

wrap_panel_delegate! {
    struct Whole {
        label: String,
    }

    impl ViewDelegate {
        fn on_layout_changed(&self, _view: Option<&mut View>, _new_bounds: Option<&Rect>) {
            lay_soon(&self.label);
        }
    }

    impl PanelDelegate {}
}

/// How a window is made.
#[derive(Clone)]
pub struct Made {
    pub label: String,
    pub url: String,
    pub title: String,
    pub area: Option<Area>,
    pub maximized: bool,
    pub ground: u32,
}

wrap_window_delegate! {
    struct Framed {
        made: Made,
    }

    impl ViewDelegate {
        fn preferred_size(&self, _view: Option<&mut View>) -> Size {
            let area = self.made.area.unwrap_or(Area { width: 1280.0, height: 860.0, ..Area::default() });
            Size { width: area.width as i32, height: area.height as i32 }
        }

        fn minimum_size(&self, _view: Option<&mut View>) -> Size {
            Size { width: 420, height: 280 }
        }
    }

    impl PanelDelegate {}

    impl WindowDelegate {
        fn on_window_created(&self, window: Option<&mut Window>) {
            if let Some(window) = window {
                shades::opened(window);
                opened(&self.made, window);
            }
        }

        fn on_window_destroyed(&self, window: Option<&mut Window>) {
            if let Some(window) = window {
                shades::closed(window);
            }
            closed(&self.made.label);
        }

        fn on_theme_colors_changed(&self, window: Option<&mut Window>, _chrome_theme: i32) {
            shades::colour(window);
        }

        fn on_window_activation_changed(&self, _window: Option<&mut Window>, _active: i32) {
            stands(&self.made.label);
        }

        fn on_window_bounds_changed(&self, _window: Option<&mut Window>, _new_bounds: Option<&Rect>) {
            stands(&self.made.label);
        }

        fn on_window_fullscreen_transition(&self, _window: Option<&mut Window>, _is_completed: i32) {
            stands(&self.made.label);
        }

        fn initial_bounds(&self, _window: Option<&mut Window>) -> Rect {
            self.made.area.map_or(Rect { x: 0, y: 0, width: 1280, height: 860 }, |area| Rect {
                x: area.x as i32,
                y: area.y as i32,
                width: area.width as i32,
                height: area.height as i32,
            })
        }

        fn initial_show_state(&self, _window: Option<&mut Window>) -> ShowState {
            if self.made.maximized { ShowState::MAXIMIZED } else { ShowState::NORMAL }
        }

        fn is_frameless(&self, _window: Option<&mut Window>) -> i32 {
            1
        }

        fn can_resize(&self, _window: Option<&mut Window>) -> i32 {
            1
        }

        fn can_maximize(&self, _window: Option<&mut Window>) -> i32 {
            1
        }

        fn can_minimize(&self, _window: Option<&mut Window>) -> i32 {
            1
        }

        fn can_close(&self, _window: Option<&mut Window>) -> i32 {
            1
        }

        // One page of Chrome's own style fits in a window and no more, so every page of a window with tabs is of the other.
        fn window_runtime_style(&self) -> RuntimeStyle {
            RuntimeStyle::ALLOY
        }

        fn linux_window_properties(&self, _window: Option<&mut Window>, properties: Option<&mut LinuxWindowProperties>) -> i32 {
            crate::name_window(properties)
        }
    }
}

pub fn open(made: Made) {
    window_create_top_level(Some(&mut Framed::new(made)));
}

fn opened(made: &Made, window: &mut Window) {
    window.set_title(Some(&CefString::from(made.title.as_str())));
    window.set_background_color(made.ground);
    window.set_to_fill_layout();
    let panel = |label: &str| panel_create(Some(&mut Whole::new(label.to_string())));
    let (Some(all), Some(over), Some(whole)) =
        (panel(&made.label), panel_create(None), panel_create(None))
    else {
        return;
    };
    all.set_background_color(made.ground);
    // Its own page is seen through what it lies in as much as through itself.
    over.set_background_color(0);
    whole.set_background_color(0);
    window.add_child_view(Some(&mut View::from(&all)));
    all.add_child_view(Some(&mut View::from(&over)));
    over.add_child_view(Some(&mut View::from(&whole)));
    let is_shown = shell(|shell| {
        shell.windows.insert(
            made.label.clone(),
            Held {
                window: window.clone(),
                all,
                ground: made.ground,
                over,
                whole: whole.clone(),
                own: None,
                url: made.url.clone(),
                came: Came::Nowhere,
                laid: Laid::default(),
                full: None,
                bare: false,
                awaited: None,
                drag: Vec::new(),
            },
        );
        let at = shell.shown.iter().position(|label| *label == made.label);
        at.map(|at| shell.shown.swap_remove(at)).is_some()
    });
    if is_shown {
        window.show();
    }
    lay(&made.label);
    let label = made.label.clone();
    profiles::with(Profile::App, move |context| {
        let own = client::view(Who::Window(label.clone()), client::BLANK, 0, context);
        let Some(own) = own else {
            return;
        };
        let is_there = shell(|shell| {
            let held = shell.windows.get_mut(&label)?;
            held.own = Some(own.clone());
            Some(())
        });
        if is_there.is_some() {
            whole.add_child_view(Some(&mut View::from(&own)));
        }
    });
}

fn closed(label: &str) {
    let (gone, emptied) = shell(|shell| {
        let held = shell.windows.remove(label);
        shell.told.remove(label);
        let pages: Vec<u32> = shell
            .pages
            .iter()
            .filter(|(_, sheet)| sheet.window == label)
            .map(|(id, _)| *id)
            .collect();
        let sheets: Vec<Sheet> = pages
            .iter()
            .filter_map(|id| shell.pages.remove(id))
            .collect();
        let emptied = emptied(shell, &sheets);
        ((held, sheets), emptied)
    });
    drop(gone);
    emptied.into_iter().for_each(profiles::let_go);
    say(Word::WindowGone {
        window: label.to_string(),
    });
}

/// The profiles whose last page is among `gone`, of those nobody holds then.
fn emptied(shell: &Shell, gone: &[Sheet]) -> Vec<Profile> {
    let mut emptied: Vec<Profile> = Vec::new();
    for Sheet { profile, .. } in gone {
        let is_open = shell.pages.values().any(|sheet| sheet.profile == *profile);
        if !is_open && !profiles::stays(*profile) && !emptied.contains(profile) {
            emptied.push(*profile);
        }
    }
    emptied
}

/// How `label` stands on the screen, told to the app.
fn stands(label: &str) {
    let Some(window) = window(label) else {
        return;
    };
    let bounds = window.bounds_in_screen();
    let screen = window.display();
    say(Word::Window {
        window: label.to_string(),
        area: Area {
            x: f64::from(bounds.x),
            y: f64::from(bounds.y),
            width: f64::from(bounds.width),
            height: f64::from(bounds.height),
        },
        scale: screen.map_or(1.0, |screen| f64::from(screen.device_scale_factor())),
        visible: window.is_visible() == 1,
        maximized: window.is_maximized() == 1,
        minimized: window.is_minimized() == 1,
        fullscreen: window.is_fullscreen() == 1,
        active: window.is_active() == 1,
    });
}

pub fn window(label: &str) -> Option<Window> {
    shell(|shell| shell.windows.get(label).map(|held| held.window.clone()))
}

/// On screen; `quiet`, the keyboard stays where it is.
pub fn show(label: &str, quiet: bool) {
    let Some(window) = window(label) else {
        return shell(|shell| shell.shown.push(label.to_string()));
    };
    let has_keyboard = quiet.then(active).flatten();
    window.show();
    if let Some(has_keyboard) = has_keyboard {
        has_keyboard.activate();
        window.bring_to_top();
    }
    stands(label);
}

/// The window that has the keyboard.
fn active() -> Option<Window> {
    let windows: Vec<Window> = shell(|shell| {
        let held = shell.windows.values();
        held.map(|held| held.window.clone()).collect()
    });
    windows.into_iter().find(|window| window.is_active() == 1)
}

/// On top of every other, with the keyboard, wherever it was put away.
pub fn focus(label: &str) {
    if let Some(window) = window(label) {
        if window.is_minimized() == 1 {
            window.restore();
        }
        window.show();
        window.bring_to_top();
        window.activate();
        stands(label);
    }
}

pub fn maximize(label: &str, on: Option<bool>) {
    if let Some(window) = window(label) {
        let is = window.is_maximized() == 1;
        match on.unwrap_or(!is) {
            wanted if wanted == is => {}
            true => window.maximize(),
            false => window.restore(),
        }
    }
}

pub fn fullscreen(label: &str, on: Option<bool>) {
    if let Some(window) = window(label) {
        let on = on.unwrap_or(window.is_fullscreen() == 0);
        window.set_fullscreen(i32::from(on));
    }
}

/// Where its own page lets the window be dragged by.
pub fn drags(label: &str, regions: &[DraggableRegion]) {
    let window = shell(|shell| {
        let held = shell.windows.get_mut(label)?;
        held.drag = regions.to_vec();
        Some(held.window.clone())
    });
    if let Some(window) = window {
        window.set_draggable_regions(Some(regions));
    }
}

/// Drawn by the engine with nothing behind what a page draws, which it says only of pages that are in no window.
const SEE_THROUGH: &str = r#"{"id":1,"method":"Emulation.setDefaultBackgroundColorOverride","params":{"color":{"r":0,"g":0,"b":0,"a":0}}}"#;

/// `label`'s own page came as far as `came`.
pub fn own_came(label: &str, is_loaded: bool) {
    let (first, told) = shell(|shell| {
        let Some(held) = shell.windows.get_mut(label) else {
            return (false, Vec::new());
        };
        let first = held.came == Came::Nowhere;
        if !is_loaded {
            held.came = Came::Begun;
            return (first, Vec::new());
        }
        held.came = Came::Loaded;
        (first, shell.told.remove(label).unwrap_or_default())
    });
    lay(label);
    // What is not seen takes no keyboard, and nothing in a new window has it.
    if first && !has_keyboard(label) {
        keys_to_own(label);
    }
    for then in told {
        with_own(label, then);
    }
}

/// Runs `then` with the browser of `label`'s own page, now or once it is there.
pub fn with_own(label: &str, then: impl FnOnce(&Browser) + 'static) {
    let own = shell(|shell| {
        let held = shell.windows.get(label)?;
        held.own.clone().filter(|_| held.came == Came::Loaded)
    });
    let browser = own.and_then(|own| own.browser());
    match browser {
        Some(browser) => then(&browser),
        None => shell(|shell| {
            let told = shell.told.entry(label.to_string()).or_default();
            told.push(Box::new(then));
        }),
    }
}

/// Whether a page in `label` has the keyboard, its own aside.
fn has_keyboard(label: &str) -> bool {
    let pages: Vec<BrowserView> = shell(|shell| {
        let pages = shell.pages.values().filter(|page| page.window == label);
        pages.filter_map(|page| page.view.clone()).collect()
    });
    pages.iter().any(|page| page.has_focus() == 1)
}

/// Whether another page in the window of page `id` has the keyboard.
pub fn is_typed_beside(id: u32) -> bool {
    let others: Vec<BrowserView> = shell(|shell| {
        let Some(window) = shell.pages.get(&id).map(|page| page.window.clone()) else {
            return Vec::new();
        };
        let others = shell.pages.iter();
        let others = others.filter(|(other, page)| **other != id && page.window == window);
        others.filter_map(|(_, page)| page.view.clone()).collect()
    });
    others.iter().any(|page| page.has_focus() == 1)
}

pub fn keyboard(label: &str) {
    shell(|shell| {
        if let Some(held) = shell.windows.get_mut(label) {
            held.awaited = None;
        }
    });
    keys_to_own(label);
}

fn keys_to_own(label: &str) {
    if let Some(own) = shell(|shell| shell.windows.get(label)?.own.clone()) {
        own.request_focus();
    }
}

/* THE PAGES. */

pub fn page(window: String, id: u32, profile: Profile, ground: u32, keeps: Option<String>) {
    shell(|shell| {
        shell.pages.insert(
            id,
            Sheet {
                window: window.clone(),
                profile,
                keeps,
                held: None,
                went: false,
                view: None,
                holds: None,
                then: Vec::new(),
            },
        );
    });
    let fill = shell(|shell| {
        shell
            .windows
            .get(&window)
            .map_or(ground, |held| held.ground)
    });
    profiles::with(profile, move |context| {
        // Closed again before its profile was read.
        if !shell(|shell| shell.pages.contains_key(&id)) {
            return;
        }
        let Some(view) = client::view(Who::Page(id), client::BLANK, ground, context) else {
            return;
        };
        // The document keeps its own base color (`ground`); only the native view exposed by a split resize wears the
        // window's canvas. A stylesheet-less page therefore stays black-on-white while the divider never flashes white.
        view.set_background_color(fill);
        let Some(holds) = panel_create(None) else {
            return;
        };
        let into = shell(|shell| {
            let sheet = shell.pages.get_mut(&id)?;
            // Another by now than it was asked for in, where it was moved meanwhile.
            let window = sheet.window.clone();
            let all = shell.windows.get(&window).map(|held| held.all.clone())?;
            sheet.view = Some(view.clone());
            sheet.holds = Some(holds.clone());
            Some((window, all))
        });
        if let Some((window, all)) = into {
            // Out of sight until it is laid: made in front, it would flash.
            holds.set_visible(0);
            holds.set_background_color(0);
            holds.add_child_view(Some(&mut View::from(&view)));
            all.add_child_view_at(Some(&mut View::from(&holds)), 0);
            lay(&window);
        }
    });
}

/// Page `id` to window `to`, with all it shows, plays and has typed in it. One that fills the screen fills that of the window
/// it comes to, and the one it left is as it was: the page itself hears of neither.
pub fn rehost(id: u32, to: String) {
    let moved = shell(|shell| {
        let to_all = shell.windows.get(&to)?.all.clone();
        let sheet = shell.pages.get_mut(&id)?;
        let holds = sheet.holds.clone();
        let from = std::mem::replace(&mut sheet.window, to.clone());
        let mut is_full = false;
        let from_all = shell.windows.get_mut(&from).map(|held| {
            is_full = held.full.take_if(|full| *full == id).is_some();
            held.all.clone()
        });
        let before = shell.windows.get_mut(&to).filter(|_| is_full);
        let before = before.and_then(|held| held.full.replace(id));
        Some((from, from_all, to_all, holds, is_full, before))
    });
    let Some((from, from_all, to_all, holds, is_full, before)) = moved else {
        return;
    };
    // One not made yet is made in the window it is of by then.
    if let Some(holds) = holds {
        let view = &mut View::from(&holds);
        if let Some(from_all) = from_all {
            from_all.remove_child_view(Some(view));
        }
        to_all.add_child_view_at(Some(view), 0);
    }
    if is_full {
        before.into_iter().for_each(unfill);
        spread(&from);
        spread(&to);
    }
    lay(&from);
    lay(&to);
}

pub fn go(id: u32, url: String) {
    shell(|shell| {
        if let Some(sheet) = shell.pages.get_mut(&id) {
            sheet.went = true;
        }
    });
    with_page(id, move |browser| {
        if let Some(frame) = browser.main_frame() {
            frame.load_url(Some(&CefString::from(url.as_str())));
        }
    });
}

/// Whether page `id` is past what it was made on.
pub fn went(id: u32) -> bool {
    shell(|shell| shell.pages.get(&id).is_some_and(|sheet| sheet.went))
}

/// Whether there is a page `id`, whichever browser that is.
pub fn is_there(id: u32) -> bool {
    shell(|shell| shell.pages.contains_key(&id))
}

/// Runs `then` with the browser of page `id`, now or once it is there.
pub fn with_page(id: u32, then: impl FnOnce(&Browser) + 'static) {
    let browser = shell(|shell| shell.pages.get(&id)?.view.clone()).and_then(|view| view.browser());
    match browser {
        Some(browser) => then(&browser),
        None => shell(|shell| {
            if let Some(sheet) = shell.pages.get_mut(&id) {
                sheet.then.push(Box::new(then));
            }
        }),
    }
}

/// The browser of `whose` is there now.
pub fn is_up(whose: &Who, browser: &Browser) {
    if let Who::Page(id) = whose {
        unseen(*id);
    }
    let (waiting, window) = shell(|shell| match whose {
        Who::Page(id) => match shell.pages.get_mut(id) {
            Some(sheet) => (std::mem::take(&mut sheet.then), Some(sheet.window.clone())),
            None => (Vec::new(), None),
        },
        Who::Window(label) => {
            let url = shell.windows.get(label).map(|held| held.url.clone());
            let begins = url.map(|url| -> Then {
                Box::new(move |browser| {
                    if let Some(host) = browser.host() {
                        host.send_dev_tools_message(Some(SEE_THROUGH.as_bytes()));
                    }
                    if let Some(frame) = browser.main_frame() {
                        frame.load_url(Some(&CefString::from(url.as_str())));
                    }
                })
            });
            (begins.into_iter().collect(), Some(label.clone()))
        }
        Who::Popup(_) | Who::Gone => (Vec::new(), None),
    });
    for then in waiting {
        then(browser);
    }
    if let Some(window) = window {
        lay_soon(&window);
    }
}

/// Tells page `id` that it is out of sight, where it is. One that never was in sight takes itself to be there, as wide as
/// nothing, and never rests: so it is put there and taken away again, with nothing drawn in between.
fn unseen(id: u32) {
    let made = shell(|shell| {
        let sheet = shell.pages.get(&id)?;
        let all = shell.windows.get(&sheet.window)?.all.clone();
        Some((sheet.holds.clone()?, all))
    });
    if let Some((holds, all)) = made.filter(|(holds, _)| holds.is_visible() == 0) {
        // Under the others it would be hidden by them.
        all.reorder_child_view(Some(&mut View::from(&holds)), -1);
        holds.set_visible(1);
        all.layout();
        holds.set_visible(0);
        all.reorder_child_view(Some(&mut View::from(&holds)), 0);
    }
}

/// The keyboard to page `id`. The engine passes over one that is not to be seen, as a page just made is until it is laid
/// and, the first of its profile, until that is read: that one has it then.
pub fn keys_to(id: u32) {
    let view = shell(|shell| {
        let sheet = shell.pages.get(&id)?;
        let is_seen = |holds: &Panel| holds.is_visible() == 1;
        let view = sheet
            .view
            .clone()
            .filter(|_| sheet.holds.as_ref().is_some_and(is_seen));
        let held = shell.windows.get_mut(&sheet.window)?;
        held.awaited = view.is_none().then_some(id);
        view
    });
    if let Some(view) = view {
        view.request_focus();
    }
}

pub fn step(id: u32, step: Step) {
    with_page(id, move |browser| match step {
        Step::Back => browser.go_back(),
        Step::Forward => browser.go_forward(),
        Step::Reload => browser.reload(),
        Step::Stop => browser.stop_load(),
    });
}

pub fn close_page(id: u32) {
    let (gone, all, emptied, is_full) = shell(|shell| {
        let gone = shell.pages.remove(&id);
        let held = gone
            .as_ref()
            .and_then(|gone| shell.windows.get_mut(&gone.window));
        let mut is_full = false;
        let all = held.map(|held| {
            is_full = held.full.take_if(|full| *full == id).is_some();
            held.all.clone()
        });
        let emptied = emptied(shell, gone.as_slice());
        (gone, all, emptied, is_full)
    });
    if let Some(gone) = gone.as_ref().filter(|_| is_full) {
        spread(&gone.window);
    }
    let was = gone.as_ref().and_then(|gone| gone.view.as_ref()?.browser());
    if let Some(was) = &was {
        self::gone(was.identifier());
        client::unheard(was.identifier());
        prints::left(was.identifier());
    }
    // The page ends with what holds it, once nothing else does: asked to close, it would close its whole window.
    if let (Some(holds), Some(all)) = (gone.and_then(|gone| gone.holds), all) {
        // What it fetches would end with it: it stays, out of sight and with nothing on it, until that is done. In private
        // everything goes.
        let stays = was.filter(|was| {
            emptied.iter().all(|gone| profiles::is_kept(*gone))
                && fetches::are_from(was.identifier())
        });
        if let Some(was) = &stays {
            if let Some(host) = was.host() {
                host.set_audio_muted(1);
            }
            // While it has a window still: sent anywhere without one, it brings the engine down.
            if let Some(frame) = was.main_frame() {
                frame.load_url(Some(&CefString::from("about:blank")));
            }
        }
        all.remove_child_view(Some(&mut View::from(&holds)));
        if let Some(was) = stays {
            shell(|shell| shell.fetching.insert(was.identifier(), holds));
            return;
        }
        // Not before the engine has let go of it, which it does off this call.
        let holds = Shut(holds);
        on_ui(move || holds.let_go());
    }
    emptied.into_iter().for_each(profiles::let_go);
}

/// Something browser `from` had on its way ended: closed meanwhile, it goes with the last of them.
pub fn fetched(from: i32) {
    if fetches::are_from(from) {
        return;
    }
    if let Some(holds) = shell(|shell| shell.fetching.remove(&from)) {
        let holds = Shut(holds);
        on_ui(move || holds.let_go());
    }
}

/// How long the pages have to go before the engine ends without them.
const GOING: i64 = 3000;

/// Ends the engine once every page is gone: it keeps what they wrote only if it is let go of in that order.
pub fn end() {
    let fetching = shell(|shell| {
        shell.ending = true;
        std::mem::take(&mut shell.fetching)
    });
    drop(fetching);
    prints::end();
    let windows: Vec<Window> = shell(|shell| {
        let held = shell.windows.values();
        held.map(|held| held.window.clone()).collect()
    });
    for window in windows {
        window.close();
    }
    // A sign-in's window is its page's own, and goes with it.
    let popups: Vec<i32> = WHO
        .read()
        .unwrap_or_else(PoisonError::into_inner)
        .iter()
        .filter(|(_, whose)| matches!(whose, Who::Popup(_)))
        .map(|(browser, _)| *browser)
        .collect();
    for popup in popups {
        let host = browser_host_get_browser_by_identifier(popup).and_then(|popup| popup.host());
        if let Some(host) = host {
            host.close_browser(1);
        }
    }
    later(GOING, || {
        eprintln!("intentic-browser: ends without a page that did not go");
        quit_message_loop();
    });
    ended();
}

/// Whether page `id` has a place in its window, seen or about to be.
pub fn is_laid(id: u32) -> bool {
    shell(|shell| {
        let held = shell
            .pages
            .get(&id)
            .and_then(|sheet| shell.windows.get(&sheet.window));
        held.is_some_and(|held| {
            let laid = held.laid.panes.iter().map(|pane| pane.page);
            laid.chain(held.laid.keep.iter().copied())
                .any(|laid| laid == id)
        })
    })
}

pub fn is_ending() -> bool {
    shell(|shell| shell.ending)
}

/// The last page went, or there was none.
pub fn ended() {
    let is_empty = WHO
        .read()
        .unwrap_or_else(PoisonError::into_inner)
        .is_empty();
    if is_empty && shell(|shell| shell.ending) {
        quit_message_loop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn place(x: f64, y: f64, width: f64, height: f64) -> Place {
        Place {
            area: Area {
                x,
                y,
                width,
                height,
            },
            viewport: 800.0,
            tall: 600.0,
        }
    }

    #[test]
    fn a_page_is_what_its_margins_leave() {
        let margins = |top, left, bottom, right| Margins {
            top,
            left,
            bottom,
            right,
        };
        let under = placed(&place(0.0, 80.0, 800.0, 520.0));
        assert_eq!(under, margins(80, 0, 0, 0));
        let beside = placed(&place(200.0, 80.0, 590.0, 510.0));
        assert_eq!(beside, margins(80, 200, 10, 10));
    }

    #[test]
    fn a_link_out_of_a_held_page_goes_to_another_site_and_not_only_past_it() {
        let out = |url: &str| goes_out("mail.test", url);
        assert!(out("https://news.test/a"));
        assert!(out("https://notmail.test/"));
        assert!(out("https://mail.test.evil.test/"));
        assert!(out("https://mail.test@evil.test/"));
        for stays in [
            "https://mail.test/inbox",
            "http://mail.test:8080/",
            "https://accounts.mail.test/?a",
            // Signing in somewhere else, which comes back.
            "https://id.test/sign-in?to=https%3A%2F%2Fmail.test%2Fdone",
            "about:blank",
            "mailto:me@news.test",
        ] {
            assert!(!out(stays), "{stays}");
        }
        assert!(!goes_out("[::1]", "http://[::1]:80/a"));
        assert!(goes_out("[::1]", "http://[::2]/a"));
    }

    #[test]
    fn a_page_kept_on_a_site_is_on_no_other() {
        let site = "https://app.test";
        assert!(is_on(site, "https://app.test/?sandbox=1") && is_on(site, "about:blank"));
        assert!(!is_on(site, "https://app.test.evil.test/") && !is_on(site, "http://app.test/"));
    }

    #[test]
    fn a_menu_takes_the_window_no_further_down_than_it_hangs() {
        let page = placed(&place(0.0, 80.0, 800.0, 520.0));
        let menu = Area {
            x: 600.0,
            y: 40.0,
            width: 200.0,
            height: 300.5,
        };
        assert_eq!(left(page, &[menu], 700), 700 - 341 - SHADE);
        let small = Area {
            y: 0.0,
            height: 10.0,
            ..menu
        };
        assert_eq!(left(page, &[small], 700), 700 - 80, "the strip itself");
        let beside = placed(&place(200.0, 80.0, 600.0, 520.0));
        assert_eq!(left(beside, &[menu], 700), 0);
    }
}
