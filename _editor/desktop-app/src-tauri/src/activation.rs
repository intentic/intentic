//! Bringing a window of the app in front on a Wayland desktop, where an app cannot un-minimise itself.
//!
//! GTK3 on Wayland is never told its window was minimised (xdg-shell has a request to minimise and no state for it), so
//! tao's `unminimize` does nothing there and `is_minimized` stays false. What brings a window back is the compositor's
//! own activation (xdg-activation-v1), which GNOME's mutter answers by un-minimising, raising and focusing the window,
//! but only with a token the desktop minted for a press the person made. GTK asks with a token it mints itself when it
//! has none, from the app's own last input, which mutter refuses for a press made outside the app's windows: the tray's
//! menu is gnome-shell's. Refused, GNOME shows "Intentic is ready" instead of the window (2026-12-04, Ubuntu 24.04).
//!
//! So the app keeps the tokens the desktop hands it: the tray's (the AppIndicator extension calls
//! `org.kde.StatusNotifierItem.ProvideXdgActivationToken` before every press on a row, which libayatana-appindicator does
//! not implement, so a filter on the session bus answers it here) and a second launch's (`XDG_ACTIVATION_TOKEN`, set by
//! the dock or the app grid, handed to the running copy through a file in the runtime directory, since the
//! single-instance plugin carries only argv). Showing a window hands GTK a fresh one first ([`before_show`]); without
//! one, a window that is mapped and not focused (minimised, or behind another) is hidden first, so the show maps it
//! anew, which a compositor shows like any new window. Everywhere else (Windows, X11) this is nothing.

/// How long a token is good for: mutter gives a startup sequence 15 s.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
const FRESH: std::time::Duration = std::time::Duration::from_secs(15);

/// Whether a token from outside is one to hand GTK: one short line. gnome-shell's carry the tray item's id, spaces and
/// all (`gnome-shell/tray-icon tray app main/1469-0-ana-laptop_TIME939292`). Pure.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn plausible(token: &str) -> bool {
    !token.is_empty() && token.len() <= 512 && !token.chars().any(char::is_control)
}

/// Whether a window about to be shown is hidden first, so the show maps it anew: on Wayland, with no token to have the
/// compositor bring it back, when it is mapped and not focused, which is all a minimised window says of itself there.
/// A window in the tray is mapped by the show anyway, and a focused one is in front already. Pure.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn remap(wayland: bool, token: bool, mapped: bool, focused: bool) -> bool {
    wayland && !token && mapped && !focused
}

#[cfg(target_os = "linux")]
mod linux {
    use super::{plausible, remap, FRESH};
    use std::path::PathBuf;
    use std::sync::{Mutex, OnceLock};
    use std::time::Instant;

    use gtk::gio;
    use gtk::glib::translate::ToGlibPtr;
    use gtk::prelude::*;

    /// The tray's last token, and when it came.
    static TRAY: Mutex<Option<(String, Instant)>> = Mutex::new(None);

    /// This launch's own token: GTK spends it on the first window, so a copy found in the handoff file is not a second
    /// launch's.
    static OWN: OnceLock<String> = OnceLock::new();

    /// Where a second launch leaves its token for the running copy: the user's runtime directory (0700, tmpfs).
    fn handoff() -> Option<PathBuf> {
        let dir = std::env::var_os("XDG_RUNTIME_DIR")?;
        Some(PathBuf::from(dir).join("dev.intentic.desktop.activation-token"))
    }

    /// Kept before GTK starts (it takes the variable for the first window): this launch's token, left where the
    /// running copy finds it if this launch turns out to be a second one.
    pub fn keep_launch_token() {
        let Some(token) = std::env::var("XDG_ACTIVATION_TOKEN")
            .ok()
            .filter(|token| plausible(token))
        else {
            return;
        };
        let _ = OWN.set(token.clone());
        let Some(path) = handoff() else {
            return;
        };
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        let written = std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .mode(0o600)
            .open(&path)
            .and_then(|mut file| file.write_all(token.as_bytes()));
        if written.is_err() {
            let _ = std::fs::remove_file(&path);
        }
    }

    /// A second launch's token, once, while fresh and not this launch's own.
    fn second_launch_token() -> Option<String> {
        let path = handoff()?;
        let age = std::fs::metadata(&path)
            .ok()?
            .modified()
            .ok()?
            .elapsed()
            .ok()?;
        let token = std::fs::read_to_string(&path).ok()?;
        let _ = std::fs::remove_file(&path);
        let token = token.trim().to_string();
        (age < FRESH && plausible(&token) && OWN.get() != Some(&token)).then_some(token)
    }

    /// The token for a show now: the tray's from a row just pressed, else a second launch's.
    fn take() -> Option<String> {
        let tray = TRAY.lock().unwrap().take();
        tray.filter(|(_, at)| at.elapsed() < FRESH)
            .map(|(token, _)| token)
            .or_else(second_launch_token)
    }

    /// Answer the tray's `ProvideXdgActivationToken` on the session bus and keep its token. libayatana-appindicator
    /// exports the tray's item on the shared session connection without that method; the AppIndicator extension calls
    /// it before it sends the row's press, so the token is here before the menu's event is. Answered as done, so the
    /// extension keeps sending one with every press (an unknown method stops it for the session) and does not
    /// withdraw it.
    pub fn hear_tray_tokens() {
        let Ok(bus) = gio::bus_get_sync(gio::BusType::Session, None::<&gio::Cancellable>) else {
            return;
        };
        bus.add_filter(|connection, message, incoming| {
            let provides = incoming
                && message.message_type() == gio::DBusMessageType::MethodCall
                && message.interface().as_deref() == Some("org.kde.StatusNotifierItem")
                && message.member().as_deref() == Some("ProvideXdgActivationToken");
            if !provides {
                return Some(message.clone());
            }
            let token = message
                .body()
                .and_then(|body| body.try_child_value(0))
                .and_then(|value| value.str().map(str::to_string))
                .filter(|token| plausible(token));
            if let Some(token) = token {
                *TRAY.lock().unwrap() = Some((token, Instant::now()));
            }
            // A filter runs without the connection's lock held, so it may send.
            let reply = message.new_method_reply();
            let _ = connection.send_message(&reply, gio::DBusSendMessageFlags::NONE);
            None
        });
    }

    /// Whether the app runs on a Wayland display, as GTK opened it.
    fn wayland() -> bool {
        gtk::gdk::Display::default()
            .is_some_and(|display| display.type_().name() == "GdkWaylandDisplay")
    }

    /// `token` handed to GTK for the next activation, which tao's `set_focus` (`gtk_window_present`) makes with it.
    fn hand_to_gtk(token: &str) {
        let (Some(display), Ok(token)) =
            (gtk::gdk::Display::default(), std::ffi::CString::new(token))
        else {
            return;
        };
        let raw: *mut gtk::gdk::ffi::GdkDisplay = display.to_glib_none().0;
        // SAFETY: a GdkWaylandDisplay (checked by the caller), on the main thread GTK runs on; GTK copies the string.
        unsafe {
            gdk_wayland_sys::gdk_wayland_display_set_startup_notification_id(
                raw.cast(),
                token.as_ptr(),
            );
        }
    }

    pub fn before_show(window: &tauri::Window) {
        if !gtk::is_initialized_main_thread() || !wayland() {
            return;
        }
        let token = take();
        let mapped = window.is_visible().unwrap_or(false);
        let focused = window.is_focused().unwrap_or(false);
        if remap(true, token.is_some(), mapped, focused) {
            let _ = window.hide();
        }
        if let Some(token) = token {
            hand_to_gtk(&token);
        }
    }
}

/// Before anything else in a launch: this launch's activation token, kept (Linux).
pub fn keep_launch_token() {
    #[cfg(target_os = "linux")]
    linux::keep_launch_token();
}

/// The tray's activation tokens, heard from the moment the tray is up (Linux).
pub fn hear_tray_tokens() {
    #[cfg(target_os = "linux")]
    linux::hear_tray_tokens();
}

/// Just before `window` is shown and focused, on the main thread: on Wayland, a fresh token handed to GTK for the
/// focus that follows, or, with none, a mapped window the reader is not in hidden so the show maps it anew. The caller
/// shows and focuses after this, in that order, through tao's queue, which keeps it.
pub fn before_show(window: &tauri::Window) {
    #[cfg(target_os = "linux")]
    linux::before_show(window);
    #[cfg(not(target_os = "linux"))]
    let _ = window;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_one_short_line_is_a_token() {
        assert!(plausible(
            "gnome-shell/tray-icon tray app main/1469-0-ana-laptop_TIME939292"
        ));
        assert!(plausible("6a9c0e3f-kwin"));
        assert!(!plausible(""));
        assert!(!plausible("line\nbreak"));
        assert!(!plausible("nul\0byte"));
        assert!(!plausible(&"x".repeat(513)));
    }

    /// Without a token, only a mapped window the reader is not in is mapped anew: a window in the tray is mapped by
    /// the show itself, and a focused one is in front. With a token, or off Wayland, nothing is remapped.
    #[test]
    fn a_window_is_mapped_anew_only_where_nothing_else_brings_it_back() {
        assert!(
            remap(true, false, true, false),
            "minimised, or behind another"
        );
        assert!(!remap(true, false, true, true), "in front already");
        assert!(!remap(true, false, false, false), "in the tray");
        assert!(
            !remap(true, true, true, false),
            "the compositor brings it back"
        );
        assert!(
            !remap(false, false, true, false),
            "X11 and Windows un-minimise"
        );
    }
}
