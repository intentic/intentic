//! WHERE ITS WINDOWS LIE: over everything, a program that fills the screen too, on a layer of the compositor's own
//! (wlr-layer-shell). They are no windows to sway, so nothing they lie over moves, loses its place or leaves full screen, and
//! the keyboard goes back to whatever had it.
//!
//! GTK 3 has that from a small library, gtk-layer-shell, which the image carries and no other desktop needs: it is opened
//! when it is first wanted rather than linked.

use std::cell::Cell;
use std::ffi::{c_char, c_int, c_void, CStr};
use std::rc::Rc;
use std::sync::OnceLock;

use gtk::glib::translate::ToGlibPtr;
use gtk::glib::Propagation;
use gtk::prelude::*;
use libloading::Library;
use tauri::WebviewWindow;

use super::super::programs::Rect;

const LIBRARY: &str = "libgtk-layer-shell.so.0";
const NAMESPACE: &CStr = c"intentic-capture";

type OfWindow = unsafe extern "C" fn(*mut c_void);
type WithNumber = unsafe extern "C" fn(*mut c_void, c_int);
type WithTwo = unsafe extern "C" fn(*mut c_void, c_int, c_int);
type WithPointer = unsafe extern "C" fn(*mut c_void, *mut c_void);
type WithText = unsafe extern "C" fn(*mut c_void, *const c_char);

struct Layers {
    init: OfWindow,
    name: WithText,
    layer: WithNumber,
    monitor: WithPointer,
    anchor: WithTwo,
    margin: WithTwo,
    zone: WithNumber,
    keyboard: WithNumber,
}

/// gtk-layer-shell.h's numbers.
const OVERLAY: c_int = 3;
/// Left, right, top, foot.
const EDGES: [c_int; 4] = [0, 1, 2, 3];
/// Over the bars that keep room for themselves, too.
const WHOLE: c_int = -1;

fn layers() -> Option<&'static Layers> {
    static LAYERS: OnceLock<Option<Layers>> = OnceLock::new();
    LAYERS
        .get_or_init(|| {
            open()
                .inspect_err(|error| eprintln!("intentic: no layer for a screenshot: {error}"))
                .ok()
        })
        .as_ref()
}

fn open() -> Result<Layers, libloading::Error> {
    // SAFETY: the types are gtk-layer-shell.h's, and the library is never closed.
    unsafe {
        let library: &'static Library = Box::leak(Box::new(Library::new(LIBRARY)?));
        Ok(Layers {
            init: *library.get(b"gtk_layer_init_for_window\0")?,
            name: *library.get(b"gtk_layer_set_namespace\0")?,
            layer: *library.get(b"gtk_layer_set_layer\0")?,
            monitor: *library.get(b"gtk_layer_set_monitor\0")?,
            anchor: *library.get(b"gtk_layer_set_anchor\0")?,
            margin: *library.get(b"gtk_layer_set_margin\0")?,
            zone: *library.get(b"gtk_layer_set_exclusive_zone\0")?,
            keyboard: *library.get(b"gtk_layer_set_keyboard_mode\0")?,
        })
    }
}

pub fn has_layers() -> bool {
    layers().is_some()
}

/// Whose keys are pressed while it is up.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Keys {
    None = 0,
    /// Its own, whatever had them.
    All = 1,
}

/// Where on its monitor a window lies.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Spot {
    /// All of it.
    Cover,
    /// As large as it is, in the middle.
    Middle,
    /// This far from the corner at the right of its foot.
    Corner(i32),
    /// This far from its left and top.
    At(i32, i32),
}

/// A window that sway is to know nothing of, before it is first shown, on the overlay layer under `namespace`. On the main thread.
pub(in crate::shell) fn raise_as(window: &gtk::Window, namespace: &CStr) -> bool {
    let Some(layers) = layers() else {
        return false;
    };
    let window: *mut gtk::ffi::GtkWindow = window.to_glib_none().0;
    // SAFETY: a live GtkWindow of ours, on the main thread, not shown yet.
    unsafe {
        (layers.init)(window.cast());
        (layers.name)(window.cast(), namespace.as_ptr());
        (layers.layer)(window.cast(), OVERLAY);
        (layers.zone)(window.cast(), WHOLE);
    }
    true
}

/// A window that sway is to know nothing of, before it is first shown. On the main thread.
pub fn raise(window: &gtk::Window) -> bool {
    raise_as(window, NAMESPACE)
}

/// Puts `window` at `spot` of `monitor` (any monitor when `None`). On the main thread.
pub(in crate::shell) fn lay_on(
    window: &gtk::Window,
    monitor: Option<&gtk::gdk::Monitor>,
    spot: Spot,
    keys: Keys,
) {
    let Some(layers) = layers() else {
        return;
    };
    let raw: *mut gtk::ffi::GtkWindow = window.to_glib_none().0;
    let (edges, margins) = match spot {
        Spot::Cover => ([true; 4], [0; 4]),
        Spot::Middle => ([false; 4], [0; 4]),
        Spot::Corner(off) => ([false, true, false, true], [0, off, 0, off]),
        Spot::At(x, y) => ([true, false, true, false], [x, 0, y, 0]),
    };
    // SAFETY: as above; the monitor is null, which is any, or GDK's own for as long as this call.
    unsafe {
        if let Some(monitor) = monitor {
            let monitor: *mut gtk::gdk::ffi::GdkMonitor = monitor.to_glib_none().0;
            (layers.monitor)(raw.cast(), monitor.cast());
        }
        for (at, edge) in EDGES.into_iter().enumerate() {
            (layers.anchor)(raw.cast(), edge, c_int::from(edges[at]));
            (layers.margin)(raw.cast(), edge, margins[at]);
        }
        (layers.keyboard)(raw.cast(), keys as c_int);
    }
}

/// Puts it at `spot` of the monitor that is at `on` of the screen. On the main thread.
pub fn lay(window: &gtk::Window, on: Rect, spot: Spot, keys: Keys) {
    let monitor = monitor_at(on);
    lay_on(window, monitor.as_ref(), spot, keys);
}

/// Gives the keyboard back while it stays up. On the main thread.
pub fn hush(window: &gtk::Window) {
    let window: *mut gtk::ffi::GtkWindow = window.to_glib_none().0;
    if let Some(layers) = layers() {
        // SAFETY: as in [`lay`].
        unsafe { (layers.keyboard)(window.cast(), Keys::None as c_int) };
    }
}

/// GDK's own word for the monitor sway has at `on`: the two know no name in common, and both know where it is.
fn monitor_at(on: Rect) -> Option<gtk::gdk::Monitor> {
    let display = gtk::gdk::Display::default()?;
    (0..display.n_monitors())
        .filter_map(|nth| display.monitor(nth))
        .find(|monitor| {
            let there = monitor.geometry();
            (i64::from(there.x()), i64::from(there.y())) == (on.x, on.y)
        })
}

/// The GTK window of one of the app's. On the main thread.
pub fn of(window: &WebviewWindow) -> Option<gtk::Window> {
    window.gtk_window().ok().map(|window| window.upcast())
}

/// The size it will have there, while it is still hidden: the compositor says it only as the window is shown, and until its
/// page has drawn itself again it would be seen at the size it was built with.
pub fn fit(window: &gtk::Window, (width, height): (i32, i32)) {
    if !window.is_visible() {
        window.size_allocate(&gtk::Rectangle::new(0, 0, width, height));
    }
}

/// Has `then` run each time `window` came up and is on the screen, as far as the compositor knows. On the main thread, as it
/// is itself.
pub fn on_screen(window: &gtk::Window, then: impl Fn() + Clone + 'static) {
    let is_new = Rc::new(Cell::new(false));
    let comes = is_new.clone();
    window.connect_map(move |_| comes.set(true));
    window.connect_draw(move |window, _| {
        if is_new.replace(false) {
            let (screen, then) = (window.display(), then.clone());
            // What is drawn is handed over as this frame ends, and an answer comes after everything said before it.
            gtk::glib::idle_add_local_once(move || {
                screen.sync();
                then();
            });
        }
        Propagation::Proceed
    });
}

/* THE LINE ROUND WHAT IS RECORDED: four thin windows just outside of it, so none of it is on the recording. */

const LINE: i64 = 2;

/// The four strips round `part`, without what would be off `on`. Pure.
fn strips(part: Rect, on: Rect) -> Vec<Rect> {
    let (right, foot) = (part.x + part.width, part.y + part.height);
    let (x, width) = (part.x - LINE, part.width + 2 * LINE);
    let strip = |x, y, width, height| Rect {
        x,
        y,
        width,
        height,
    };
    [
        strip(x, part.y - LINE, width, LINE),
        strip(x, foot, width, LINE),
        strip(part.x - LINE, part.y, LINE, part.height),
        strip(right, part.y, LINE, part.height),
    ]
    .into_iter()
    .filter_map(|strip| {
        let (left, top) = (strip.x.max(on.x), strip.y.max(on.y));
        let width = (strip.x + strip.width).min(on.x + on.width) - left;
        let height = (strip.y + strip.height).min(on.y + on.height) - top;
        (width > 0 && height > 0).then_some(Rect {
            x: left,
            y: top,
            width,
            height,
        })
    })
    .collect()
}

thread_local! {
    /// GTK's, so the main thread's.
    static OUTLINE: std::cell::RefCell<Vec<gtk::Window>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// On the main thread.
pub fn outline(part: Rect, on: Rect, colour: (f64, f64, f64)) {
    clear_outline();
    let windows = strips(part, on).into_iter().filter_map(|strip| {
        let window = gtk::Window::new(gtk::WindowType::Toplevel);
        window.set_decorated(false);
        window.set_app_paintable(true);
        window.connect_draw(move |_, on| {
            on.set_source_rgb(colour.0, colour.1, colour.2);
            let _ = on.paint();
            Propagation::Stop
        });
        if !raise(&window) {
            return None;
        }
        let side = |size: i64| i32::try_from(size).unwrap_or(i32::MAX);
        window.set_size_request(side(strip.width), side(strip.height));
        lay(
            &window,
            on,
            Spot::At(side(strip.x - on.x), side(strip.y - on.y)),
            Keys::None,
        );
        window.show_all();
        Some(window)
    });
    let windows = windows.collect();
    OUTLINE.with(|held| *held.borrow_mut() = windows);
}

/// On the main thread.
pub fn clear_outline() {
    for window in OUTLINE.with(|held| std::mem::take(&mut *held.borrow_mut())) {
        // SAFETY: a window of ours that nothing holds any more.
        unsafe { window.destroy() };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(x: i64, y: i64, width: i64, height: i64) -> Rect {
        Rect {
            x,
            y,
            width,
            height,
        }
    }

    #[test]
    fn the_line_is_outside_of_what_is_recorded() {
        let on = rect(0, 0, 100, 100);
        let part = rect(20, 30, 40, 20);
        let all = strips(part, on);
        assert_eq!(all.len(), 4);
        for strip in all {
            let apart = strip.x + strip.width <= part.x
                || strip.x >= part.x + part.width
                || strip.y + strip.height <= part.y
                || strip.y >= part.y + part.height;
            assert!(apart, "{strip:?} is on the recording");
        }
    }

    #[test]
    fn a_whole_monitor_has_no_line_round_it() {
        let on = rect(1920, 0, 100, 100);
        assert_eq!(strips(on, on), []);
        // At the monitor's left edge, the one there goes and the others end at it.
        let left = strips(rect(1920, 40, 50, 20), on);
        assert_eq!(left.len(), 3);
        assert!(left.iter().all(|strip| strip.x >= 1920));
    }
}
