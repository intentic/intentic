//! INTENTIC BROWSER AS A PROGRAM OF ITS OWN (2026-12-22): one install puts two in a dock or a Start menu, and a browser
//! window belongs to the browser's, under its name and icon, where a pin of it opens the browser again.
//! - Linux: the window's class (X11) and application id (Wayland), which linux/intentic-browser.desktop names.
//! - Windows: the taskbar id its Start menu shortcut carries (installer-hooks.nsh), with what a pin runs.

use tauri::Window;

#[cfg(target_os = "linux")]
pub const CLASS: &str = "intentic-browser";

/// Before the window is shown: a dock reads whose a window is as it appears.
pub fn put(window: &Window) {
    if let Ok(icon) = tauri::image::Image::from_bytes(include_bytes!("../../icons/browser.png")) {
        // What a running window's taskbar button draws, which `set_icon` leaves the program's (badge.rs `big_icon`).
        #[cfg(windows)]
        {
            let (own, icon) = (window.clone(), icon.clone());
            let _ =
                window.run_on_main_thread(move || crate::badge::big_icon::put_shared(&own, &icon));
        }
        let _ = window.set_icon(icon);
    }
    system::put(window);
}

#[cfg(target_os = "linux")]
mod system {
    use super::CLASS;
    use gtk::glib::translate::ToGlibPtr;
    use gtk::prelude::*;

    pub fn put(window: &tauri::Window) {
        let own = window.clone();
        let _ = window.run_on_main_thread(move || {
            let Ok(own) = own.gtk_window() else {
                return;
            };
            match own.window() {
                Some(surface) => name(&surface),
                // Its surface is made as it is first shown, and has the class by the time anything draws it.
                None => {
                    own.connect_realize(|own| {
                        if let Some(surface) = own.window() {
                            name(&surface);
                        }
                    });
                }
            }
        });
    }

    fn name(surface: &gtk::gdk::Window) {
        if surface.type_().name() == "GdkWaylandWindow" {
            let Ok(class) = std::ffi::CString::new(CLASS) else {
                return;
            };
            let raw: *mut gtk::gdk::ffi::GdkWindow = surface.to_glib_none().0;
            // SAFETY: a GdkWaylandWindow (just checked), on the main thread GTK runs on; GDK copies the string.
            unsafe {
                gdk_wayland_sys::gdk_wayland_window_set_application_id(raw.cast(), class.as_ptr());
            }
            return;
        }
        // GTK gives every window the program's class as it makes it, so this one's is written over: the instance and the
        // class, each ended by a zero.
        gtk::gdk::property_change(
            surface,
            &gtk::gdk::Atom::intern("WM_CLASS"),
            &gtk::gdk::Atom::intern("STRING"),
            8,
            gtk::gdk::PropMode::Replace,
            gtk::gdk::ChangeData::UChars(format!("{CLASS}\0{CLASS}\0").as_bytes()),
        );
    }
}

#[cfg(windows)]
mod system {
    use tauri::Manager;

    pub fn put(window: &tauri::Window) {
        let Some(program) = std::env::current_exe()
            .ok()
            .and_then(|path| path.into_os_string().into_string().ok())
        else {
            return;
        };
        let id = format!("{}.browser", window.app_handle().config().identifier);
        let relaunch = crate::badge::Relaunch {
            command: format!("\"{program}\" {}", crate::browser::ARG),
            name: crate::browser::NAME.into(),
            icon: super::icon(&program),
        };
        let own = window.clone();
        let _ = window.run_on_main_thread(move || {
            if let Err(error) = crate::badge::put_taskbar_id(&own, &id, &relaunch) {
                eprintln!("intentic: the browser's window kept the app's taskbar button: {error}");
            }
        });
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
mod system {
    pub fn put(_window: &tauri::Window) {}
}

/// The browser's icon as Windows names one: the file installed beside `program`, or the program's own where it is not.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn icon(program: &str) -> String {
    let beside = std::path::Path::new(program).with_file_name("browser.ico");
    if beside.is_file() {
        beside.display().to_string()
    } else {
        format!("{program},0")
    }
}
