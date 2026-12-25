//! A WINDOW OF A TAB'S OWN DRAGGED BACK OVER ITS STRIP by the bar it is moved by. The system moves it, and some say where to
//! only once it is let go, so the pointer is watched from here for as long as it holds it: once that is over the strip, the
//! window is out of sight and the strip draws it as a tab under the pointer; off the strip again it is a window under the
//! pointer once more; and let go over it, it is back.
//!
//! Where a program may not know where the pointer is (Wayland), it is put back by its buttons and its menu alone.

use super::own_window::{self, Thing};
use super::{view, Browser};
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Manager, PhysicalPosition};

const EVENT: &str = "browser://docking";

/// How high a strip is (the web's `--bar-height`), and how far below it a tab there has left it, in its page's pixels, as a
/// drag off it leaves it (the web's features/browsers/strip/stripCarry.ts).
const STRIP: f64 = 40.0;
const LEAVES: f64 = 22.0;

const STEP: Duration = Duration::from_millis(16);

/// How long a strip has to take back what was let go over it, before that is shown where it was let go.
const TAKES_WITHIN: Duration = Duration::from_secs(2);

/// The one window a hand can hold is watched already.
static WATCHES: AtomicBool = AtomicBool::new(false);

/// What the strip's page hears of a window held over it.
#[derive(Debug, Clone, Serialize)]
struct Docking {
    thing: Thing,
    x: f64,
    viewport: f64,
    now: Now,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Now {
    Over,
    Left,
    Dropped,
}

/// The strip on screen, and how many of the screen's pixels one of its page's is.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Zone {
    left: f64,
    top: f64,
    width: f64,
    scale: f64,
}

impl Zone {
    fn of(app: &AppHandle, strip: &str) -> Option<Self> {
        view::sight(app, strip).filter(|sight| sight.seen)?;
        let stood = view::stood(app, strip)?;
        Some(Zone {
            left: f64::from(stood.inner.0),
            top: f64::from(stood.inner.1),
            width: f64::from(stood.size.0),
            scale: stood.scale,
        })
    }

    /// Whether a pointer at `at` is over it, where it `was` before. Pure.
    fn has(self, at: PhysicalPosition<f64>, was: bool) -> bool {
        let below = (STRIP + if was { LEAVES } else { 0.0 }) * self.scale;
        let above = if was { LEAVES * self.scale } else { 0.0 };
        (self.left..self.left + self.width).contains(&at.x)
            && (self.top - above..self.top + below).contains(&at.y)
    }
}

/// Window `label` has been taken hold of by its bar, for the system to move. Any thread: where the pointer is, is the main
/// one's to say. One moved by the pointer that is taking its tab out (`own_window::carry`) is held by no bar.
pub fn taken_hold_of(app: &AppHandle, label: &str) {
    if app.state::<Browser>().carried().is_some() {
        return;
    }
    let Some(held) = own_window::strip_with(app, label) else {
        return;
    };
    if WATCHES.swap(true, Ordering::SeqCst) {
        return;
    }
    let (own, label) = (app.clone(), label.to_owned());
    let _ = app.run_on_main_thread(move || watch(&own, &label, held));
}

/// On the main thread.
fn watch(app: &AppHandle, label: &str, (strip, thing): (String, Thing)) {
    let Some((at, stood)) = pointer(app).zip(view::stood(app, label)) else {
        return WATCHES.store(false, Ordering::SeqCst);
    };
    let held = Held {
        app: app.clone(),
        label: label.to_string(),
        strip,
        thing,
        grip: (
            at.x - f64::from(stood.corner.0),
            at.y - f64::from(stood.corner.1),
        ),
    };
    std::thread::spawn(move || {
        if held.comes_over() {
            held.follow();
        }
        WATCHES.store(false, Ordering::SeqCst);
    });
}

/// Whether a pointer that is `over` the strip brings a window back to it: one taken hold of right there, over the strip's own
/// edge, is to be off it first. Pure.
fn turns(was_off: &mut bool, over: bool) -> bool {
    *was_off |= !over;
    over && *was_off
}

struct Held {
    app: AppHandle,
    /// Its window.
    label: String,
    strip: String,
    thing: Thing,
    /// Where in the window the pointer holds it.
    grip: (f64, f64),
}

impl Held {
    /// Waits for the system to bring it over the strip, and has it from there. Off the main thread. False where it is let go
    /// before that.
    fn comes_over(&self) -> bool {
        let mut was_off = false;
        // allow(product-polling): for as long as a button is held on a window's bar; the system that moves it says where only
        // at the end on some desktops
        loop {
            let Some((at, true)) = ask(&self.app) else {
                return false;
            };
            if turns(
                &mut was_off,
                self.zone().is_some_and(|zone| zone.has(at, false)),
            ) {
                let (app, label) = (self.app.clone(), self.label.clone());
                let _ = self.app.run_on_main_thread(move || {
                    let_go_of(&app, &label);
                    view::hide_window(&app, &label);
                });
                self.say(at, Now::Over);
                return true;
            }
            std::thread::sleep(STEP);
        }
    }

    fn zone(&self) -> Option<Zone> {
        Zone::of(&self.app, &self.strip)
    }

    fn say(&self, at: PhysicalPosition<f64>, now: Now) {
        let Some(zone) = self.zone() else {
            return;
        };
        let docking = Docking {
            thing: self.thing.clone(),
            x: at.x - zone.left,
            viewport: zone.width,
            now,
        };
        view::say(&self.app, &self.strip, EVENT, docking);
    }

    /// Until the button is let go. Off the main thread, which it asks for the pointer.
    fn follow(&self) {
        let mut over = true;
        let mut last = None;
        // allow(product-polling): as above, while the same button is held
        loop {
            std::thread::sleep(STEP);
            let Some((at, is_down)) = ask(&self.app) else {
                break;
            };
            let was = over;
            over = self.zone().is_some_and(|zone| zone.has(at, over));
            if !is_down {
                break;
            }
            if last == Some((at.x, at.y)) && was == over {
                continue;
            }
            last = Some((at.x, at.y));
            if over {
                if !was {
                    view::hide_window(&self.app, &self.label);
                }
                self.say(at, Now::Over);
                continue;
            }
            let corner = (
                (at.x - self.grip.0).round() as i32,
                (at.y - self.grip.1).round() as i32,
            );
            view::put(&self.app, &self.label, corner);
            if was {
                self.say(at, Now::Left);
                view::show(&self.app, &self.label, true);
            }
        }
        if over {
            let at = ask(&self.app).map_or(PhysicalPosition::default(), |(at, _)| at);
            self.say(at, Now::Dropped);
            std::thread::sleep(TAKES_WITHIN);
        }
        // Still here: let go of off the strip, or the strip never took it.
        if own_window::strip_with(&self.app, &self.label).is_some() {
            own_window::raise(&self.app, &self.label);
        }
    }
}

/// Where the pointer is, and whether a button of it is held, asked for on the main thread.
fn ask(app: &AppHandle) -> Option<(PhysicalPosition<f64>, bool)> {
    let (said, heard) = std::sync::mpsc::channel();
    let own = app.clone();
    app.run_on_main_thread(move || {
        let _ = said.send(pointer(&own).map(|at| (at, is_held())));
    })
    .ok()?;
    heard.recv_timeout(Duration::from_secs(2)).ok()?
}

fn pointer(app: &AppHandle) -> Option<PhysicalPosition<f64>> {
    #[cfg(target_os = "linux")]
    {
        use gtk::gdk::prelude::DisplayExtManual as _;
        if gtk::gdk::Display::default().is_none_or(|display| display.backend().is_wayland()) {
            return None;
        }
    }
    app.cursor_position().ok()
}

/// Whether the button that moves a window is down, whoever has the pointer.
#[cfg(target_os = "linux")]
fn is_held() -> bool {
    use gtk::prelude::*;
    let Some(pointer) = gtk::gdk::Display::default()
        .and_then(|display| display.default_seat())
        .and_then(|seat| seat.pointer())
    else {
        return false;
    };
    gtk::gdk::Screen::default()
        .and_then(|screen| screen.root_window())
        .is_some_and(|root| {
            let (_, _, _, held) = root.device_position(&pointer);
            held.contains(gtk::gdk::ModifierType::BUTTON1_MASK)
        })
}

/// Either: which of the two is the first one is the person's to have set.
#[cfg(windows)]
fn is_held() -> bool {
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON};
    [VK_LBUTTON, VK_RBUTTON]
        .into_iter()
        // SAFETY: reads the state of a key.
        .any(|button| unsafe { GetAsyncKeyState(i32::from(button.0)) } < 0)
}

#[cfg(not(any(target_os = "linux", windows)))]
fn is_held() -> bool {
    false
}

/// The system's own move of window `label` is over: elsewhere it ends as the window goes out of sight.
fn let_go_of(app: &AppHandle, label: &str) {
    #[cfg(windows)]
    if let Some(own) = app.get_window(label).and_then(|window| window.hwnd().ok()) {
        use windows::Win32::UI::WindowsAndMessaging::{SendMessageW, WM_CANCELMODE};
        // SAFETY: a plain message to this app's own window, on the thread it is of.
        unsafe { SendMessageW(own, WM_CANCELMODE, None, None) };
    }
    #[cfg(not(windows))]
    let _ = (app, label);
}

#[cfg(test)]
mod tests {
    use super::*;

    const ZONE: Zone = Zone {
        left: 100.0,
        top: 50.0,
        width: 1000.0,
        scale: 2.0,
    };

    #[test]
    fn a_pointer_is_over_the_strip_until_it_is_well_off_it() {
        let at = |x: f64, y: f64| PhysicalPosition::new(x, y);
        assert!(ZONE.has(at(100.0, 50.0), false));
        assert!(ZONE.has(at(600.0, 129.0), false));
        assert!(!ZONE.has(at(600.0, 131.0), false));
        assert!(
            ZONE.has(at(600.0, 131.0), true),
            "a little below, not yet off"
        );
        assert!(!ZONE.has(at(600.0, 175.0), true));
        assert!(!ZONE.has(at(99.0, 60.0), true));
    }

    #[test]
    fn a_window_turns_back_once_it_has_been_off_the_strip() {
        let mut was_off = false;
        // Taken hold of right over the strip: nothing until it has been off it.
        assert!(!turns(&mut was_off, true));
        assert!(!turns(&mut was_off, true));
        assert!(!turns(&mut was_off, false));
        assert!(turns(&mut was_off, true));
    }
}
