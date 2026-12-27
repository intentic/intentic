//! What the engine draws beside a page, its menu and the questions it asks in a dialog, in the colours of the app that has
//! the window. A dialog has those of its window; a menu is painted by GTK.

use crate::wire::Shades;
use cef::sys::cef_color_id_t as ids;
use cef::*;
use std::cell::{Cell, OnceCell, RefCell};
use std::ffi::{CStr, c_char, c_int, c_void};
use std::mem::transmute;
use std::ptr::null_mut;

thread_local! {
    static WORN: Cell<Option<Shades>> = const { Cell::new(None) };
    /// Every window there is, a page's own among them.
    static WINDOWS: RefCell<Vec<Window>> = const { RefCell::new(Vec::new()) };
    static SHEET: OnceCell<Option<Sheet>> = const { OnceCell::new() };
}

pub fn wear(shades: Shades) {
    WORN.set(Some(shades));
    SHEET.with(|sheet| {
        if let Some(sheet) = sheet.get_or_init(Sheet::laid) {
            sheet.say(&shades.gtk());
        }
    });
    // The engine asks each for its colours ([`colour`]) as its theme changes.
    let windows = WINDOWS.with_borrow(Vec::clone);
    windows.iter().for_each(ImplWindow::theme_changed);
}

pub fn opened(window: &Window) {
    WINDOWS.with_borrow_mut(|windows| windows.push(window.clone()));
}

pub fn closed(window: &Window) {
    let same = window.clone();
    WINDOWS.with_borrow_mut(|windows| {
        windows.retain(|held| held.is_same(Some(&mut View::from(&same))) == 0)
    });
}

/// Gives `window` its colours, each time the engine has made its own anew.
pub fn colour(window: Option<&mut Window>) {
    let (Some(window), Some(shades)) = (window, WORN.get()) else {
        return;
    };
    for (id, shade) in colours(&shades) {
        window.set_theme_color(id as i32, shade);
    }
}

/// The sheet laid over GTK's own, by which the engine paints a menu whatever colours it has itself. Nothing where it opened
/// no GTK 3: it then paints a menu in its colours.
struct Sheet {
    of_gtk: *mut c_void,
    load: extern "C" fn(*mut c_void, *const c_char, isize, *mut *mut c_void) -> c_int,
}

impl Sheet {
    fn laid() -> Option<Self> {
        /// GTK's `GTK_STYLE_PROVIDER_PRIORITY_USER`: over the desktop's theme and what the person changed in it.
        const OVER_ALL: u32 = 800;
        // SAFETY: `RTLD_NOLOAD` finds only what the engine has opened, which stays open, and each name is a function of
        // GTK 3's (or of GDK's, which it brings) with the signature given it here. This is the engine's thread, on which
        // it uses GTK itself.
        unsafe {
            let gtk = libc::dlopen(
                c"libgtk-3.so.0".as_ptr(),
                libc::RTLD_LAZY | libc::RTLD_NOLOAD,
            );
            if gtk.is_null() {
                return None;
            }
            let named =
                |name: &CStr| Some(libc::dlsym(gtk, name.as_ptr())).filter(|at| !at.is_null());
            let screen: extern "C" fn() -> *mut c_void =
                transmute(named(c"gdk_screen_get_default")?);
            let make: extern "C" fn() -> *mut c_void = transmute(named(c"gtk_css_provider_new")?);
            let lay: extern "C" fn(*mut c_void, *mut c_void, u32) =
                transmute(named(c"gtk_style_context_add_provider_for_screen")?);
            let load = transmute::<
                *mut c_void,
                extern "C" fn(*mut c_void, *const c_char, isize, *mut *mut c_void) -> c_int,
            >(named(c"gtk_css_provider_load_from_data")?);
            let screen = Some(screen()).filter(|screen| !screen.is_null())?;
            let of_gtk = make();
            lay(screen, of_gtk, OVER_ALL);
            Some(Self { of_gtk, load })
        }
    }

    fn say(&self, css: &str) {
        let length = isize::try_from(css.len()).unwrap_or_default();
        (self.load)(self.of_gtk, css.as_ptr().cast(), length, null_mut());
    }
}

/// What the engine calls each thing. Pure.
fn colours(shades: &Shades) -> [(ids, u32); 27] {
    let Shades {
        plate,
        picked,
        ink,
        faint,
        line,
        main,
        on_main,
    } = *shades;
    [
        (ids::CEF_ColorMenuBackground, plate),
        (ids::CEF_ColorMenuBorder, line),
        (ids::CEF_ColorMenuSeparator, line),
        (ids::CEF_ColorMenuIcon, ink),
        (ids::CEF_ColorMenuIconDisabled, faint),
        (ids::CEF_ColorMenuItemBackgroundSelected, picked),
        (ids::CEF_ColorMenuItemForeground, ink),
        (ids::CEF_ColorMenuItemForegroundSelected, ink),
        (ids::CEF_ColorMenuItemForegroundDisabled, faint),
        (ids::CEF_ColorMenuItemForegroundSecondary, faint),
        (ids::CEF_ColorDialogBackground, plate),
        (ids::CEF_ColorDialogForeground, ink),
        (ids::CEF_ColorLabelForeground, ink),
        (ids::CEF_ColorLabelForegroundSecondary, faint),
        (ids::CEF_ColorButtonBackground, picked),
        (ids::CEF_ColorButtonForeground, ink),
        (ids::CEF_ColorButtonBorder, line),
        (ids::CEF_ColorButtonBackgroundProminent, main),
        (ids::CEF_ColorButtonForegroundProminent, on_main),
        (ids::CEF_ColorButtonBackgroundTonal, picked),
        (ids::CEF_ColorButtonForegroundTonal, ink),
        (ids::CEF_ColorButtonBackgroundProminentFocused, main),
        (ids::CEF_ColorTextfieldBackground, picked),
        (ids::CEF_ColorTextfieldForeground, ink),
        (ids::CEF_ColorFocusableBorderFocused, main),
        (ids::CEF_ColorFocusableBorderUnfocused, line),
        (ids::CEF_ColorBubbleBorder, line),
    ]
}
