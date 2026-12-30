//! FULLSCREEN SHUTDOWN COVER: fades smoothly over every monitor the moment a restart or shutdown begins, so the screen
//! responds immediately instead of sitting frozen on a settings card while sandboxes stop. Inspired by Omarchy's
//! `ShutdownCover.qml`: one `wlr-layer-shell` overlay per monitor, transparent on frame 1 so mapping never flashes black,
//! blank cursor, exclusive keyboard focus, and instant teardown if the reboot is refused so the error notice stays visible.

use tauri::AppHandle;

use crate::os::Verb;

/// Smooth ease-out fade duration, overlapping `ic os reboot` rather than adding to it.
const FADE_MS: u64 = 280;

/// Whether `verb` takes the machine down straight away without a multi-minute image download first.
pub(crate) fn should_cover_at_start(verb: Verb) -> bool {
    matches!(
        verb,
        Verb::Reboot | Verb::Recovery | Verb::Shutdown | Verb::Rollback { apply: true }
    )
}

/// For `ic os update --apply`, staging may download an image first; raise the cover once `ic` prints that staging is
/// finished and the reboot itself has begun. Pure.
pub(crate) fn line_starts_reboot(verb: Verb, line: &str) -> bool {
    matches!(verb, Verb::Update { apply: true }) && line.to_ascii_lowercase().contains("rebooting")
}

/// Cubic ease-out progress in `0.0..=1.0`. Pure.
fn ease_out_cubic(elapsed_ms: u64, duration_ms: u64) -> f64 {
    if duration_ms == 0 || elapsed_ms >= duration_ms {
        return 1.0;
    }
    let t = elapsed_ms as f64 / duration_ms as f64;
    let inv = 1.0 - t;
    1.0 - inv * inv * inv
}

/// Fade the fullscreen shutdown cover in over every monitor (Linux kiosk mode only; idempotent).
pub(crate) fn show(app: &AppHandle) {
    #[cfg(target_os = "linux")]
    linux::show(app);
    #[cfg(not(target_os = "linux"))]
    let _ = app;
}

/// Snap straight back to the desktop when a restart/shutdown is refused or fails.
pub(crate) fn hide(app: &AppHandle) {
    #[cfg(target_os = "linux")]
    linux::hide(app);
    #[cfg(not(target_os = "linux"))]
    let _ = app;
}

#[cfg(target_os = "linux")]
mod linux {
    use std::cell::{Cell, RefCell};
    use std::ffi::CStr;
    use std::rc::Rc;
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::time::{Duration, Instant};

    use gtk::cairo;
    use gtk::glib::{ControlFlow, Propagation};
    use gtk::prelude::*;
    use tauri::AppHandle;

    use super::{ease_out_cubic, FADE_MS};
    use crate::shell::capture::surface::{self, Keys, Spot};

    const NAMESPACE: &CStr = c"intentic-shutdown";
    /// Backstop so a stalled shutdown never leaves the screen permanently covered.
    const SAFETY_LIMIT: Duration = Duration::from_secs(30);
    /// Sunset ground (`#090c15`, matching `sway.conf` and `lock.conf`).
    const GROUND: (f64, f64, f64) = (9.0 / 255.0, 12.0 / 255.0, 21.0 / 255.0);
    /// Intentic lotus mark (`#e07b27`, matching `tabIcon.ts`).
    const LOTUS: (f64, f64, f64) = (224.0 / 255.0, 123.0 / 255.0, 39.0 / 255.0);
    /// Target height of the centered lotus mark in logical pixels.
    const MARK_SIZE: f64 = 76.0;

    /// Whether a cover is shown or queued; second `show` calls are no-ops so the safety timer stays armed.
    static ACTIVE: AtomicBool = AtomicBool::new(false);
    /// Monotonic token so a queued `show` or `hide` cannot undo a newer transition.
    static GENERATION: AtomicU64 = AtomicU64::new(0);

    thread_local! {
        static WINDOWS: RefCell<Vec<gtk::Window>> = const { RefCell::new(Vec::new()) };
    }

    pub(super) fn show(app: &AppHandle) {
        if !crate::os::kiosk() || !surface::has_layers() {
            return;
        }
        if ACTIVE.swap(true, Ordering::SeqCst) {
            return;
        }
        let token = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
        let _ = app.run_on_main_thread(move || show_on_main(token));
    }

    pub(super) fn hide(app: &AppHandle) {
        ACTIVE.store(false, Ordering::SeqCst);
        let token = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
        let _ = app.run_on_main_thread(move || clear_on_main(token));
    }

    fn show_on_main(token: u64) {
        if GENERATION.load(Ordering::SeqCst) != token {
            return;
        }
        if WINDOWS.with(|held| !held.borrow().is_empty()) {
            return;
        }
        let Some(display) = gtk::gdk::Display::default() else {
            ACTIVE.store(false, Ordering::SeqCst);
            return;
        };
        let count = display.n_monitors();
        let monitors: Vec<Option<gtk::gdk::Monitor>> = if count > 0 {
            (0..count).map(|nth| display.monitor(nth)).collect()
        } else {
            vec![None]
        };
        let started = Instant::now();
        let mut windows = Vec::with_capacity(monitors.len());
        for monitor in monitors {
            if let Some(window) = make_cover(monitor.as_ref(), started) {
                windows.push(window);
            }
        }
        if windows.is_empty() {
            ACTIVE.store(false, Ordering::SeqCst);
            return;
        }
        WINDOWS.with(|held| *held.borrow_mut() = windows);
        gtk::glib::timeout_add_local_once(SAFETY_LIMIT, move || {
            if GENERATION.load(Ordering::SeqCst) == token {
                ACTIVE.store(false, Ordering::SeqCst);
                clear_on_main(token);
            }
        });
    }

    fn clear_on_main(token: u64) {
        if GENERATION.load(Ordering::SeqCst) != token {
            return;
        }
        for window in WINDOWS.with(|held| std::mem::take(&mut *held.borrow_mut())) {
            // SAFETY: a window of ours on the main thread that nothing holds any more.
            unsafe { window.destroy() };
        }
    }

    fn make_cover(monitor: Option<&gtk::gdk::Monitor>, started: Instant) -> Option<gtk::Window> {
        let window = gtk::Window::new(gtk::WindowType::Toplevel);
        window.set_decorated(false);
        window.set_app_paintable(true);
        if let Some(visual) = GtkWindowExt::screen(&window).and_then(|screen| screen.rgba_visual())
        {
            window.set_visual(Some(&visual));
        }
        if !surface::raise_as(&window, NAMESPACE) {
            return None;
        }
        surface::lay_on(&window, monitor, Spot::Cover, Keys::All);

        window.connect_realize(|window| {
            if let Some(gdk_window) = window.window() {
                if let Some(cursor) = gtk::gdk::Cursor::from_name(&gdk_window.display(), "none") {
                    gdk_window.set_cursor(Some(&cursor));
                }
            }
        });

        let alpha = Rc::new(Cell::new(0.0_f64));
        let drawn_alpha = alpha.clone();
        window.connect_draw(move |window, on| {
            let alloc = window.allocation();
            paint(
                on,
                f64::from(alloc.width()),
                f64::from(alloc.height()),
                drawn_alpha.get(),
            );
            Propagation::Stop
        });

        window.add_tick_callback(move |window, _| {
            let elapsed = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
            let next = ease_out_cubic(elapsed, FADE_MS);
            alpha.set(next);
            window.queue_draw();
            if next >= 1.0 {
                ControlFlow::Break
            } else {
                ControlFlow::Continue
            }
        });

        window.show_all();
        Some(window)
    }

    /// Paint the Sunset ground and centered 5-petal Intentic lotus mark at `alpha`.
    fn paint(on: &cairo::Context, width: f64, height: f64, alpha: f64) {
        on.set_operator(cairo::Operator::Source);
        on.set_source_rgba(GROUND.0, GROUND.1, GROUND.2, alpha);
        let _ = on.paint();
        if alpha <= 0.0 || width <= 0.0 || height <= 0.0 {
            return;
        }
        on.set_operator(cairo::Operator::Over);
        on.set_antialias(cairo::Antialias::Best);
        let scale = MARK_SIZE / 24.0;
        let _ = on.save();
        on.translate(width * 0.5, height * 0.5);
        on.scale(scale, scale);
        on.translate(-16.0, -13.3);
        draw_lotus(on, alpha);
        let _ = on.restore();
    }

    /// The canonical five-petal lotus from `tabIcon.ts` / `sanctum.css`.
    fn draw_lotus(on: &cairo::Context, alpha: f64) {
        for angle in [-74.0_f64, 74.0] {
            let _ = on.save();
            on.translate(16.0, 22.6);
            on.rotate(angle.to_radians());
            on.translate(-16.0, -22.6);
            on.move_to(16.0, 9.5);
            on.curve_to(18.1, 12.5, 19.2, 15.2, 19.2, 17.6);
            on.curve_to(19.2, 19.8, 18.1, 21.7, 16.0, 23.2);
            on.curve_to(13.9, 21.7, 12.8, 19.8, 12.8, 17.6);
            on.curve_to(12.8, 15.2, 13.9, 12.5, 16.0, 9.5);
            on.close_path();
            on.set_source_rgba(LOTUS.0, LOTUS.1, LOTUS.2, 0.55 * alpha);
            let _ = on.fill();
            let _ = on.restore();
        }
        for angle in [-39.0_f64, 39.0] {
            let _ = on.save();
            on.translate(16.0, 21.7);
            on.rotate(angle.to_radians());
            on.translate(-16.0, -21.7);
            on.move_to(16.0, 6.4);
            on.curve_to(18.4, 9.8, 19.6, 12.8, 19.6, 15.5);
            on.curve_to(19.6, 18.0, 18.4, 20.1, 16.0, 21.8);
            on.curve_to(13.6, 20.1, 12.4, 18.0, 12.4, 15.5);
            on.curve_to(12.4, 12.8, 13.6, 9.8, 16.0, 6.4);
            on.close_path();
            on.set_source_rgba(LOTUS.0, LOTUS.1, LOTUS.2, 0.78 * alpha);
            let _ = on.fill();
            let _ = on.restore();
        }
        on.move_to(16.0, 3.4);
        on.curve_to(18.8, 7.4, 20.2, 10.9, 20.2, 14.0);
        on.curve_to(20.2, 16.9, 18.8, 19.4, 16.0, 21.3);
        on.curve_to(13.2, 19.4, 11.8, 16.9, 11.8, 14.0);
        on.curve_to(11.8, 10.9, 13.2, 7.4, 16.0, 3.4);
        on.close_path();
        on.set_source_rgba(LOTUS.0, LOTUS.1, LOTUS.2, alpha);
        let _ = on.fill();
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn painting_the_cover_draws_ground_and_lotus_at_full_opacity_and_stays_clear_at_zero() {
            let mut clear = cairo::ImageSurface::create(cairo::Format::ARgb32, 160, 120).unwrap();
            {
                let ctx = cairo::Context::new(&clear).unwrap();
                paint(&ctx, 160.0, 120.0, 0.0);
            }
            assert!(clear.data().unwrap().iter().all(|&byte| byte == 0));

            let mut opaque = cairo::ImageSurface::create(cairo::Format::ARgb32, 160, 120).unwrap();
            {
                let ctx = cairo::Context::new(&opaque).unwrap();
                paint(&ctx, 160.0, 120.0, 1.0);
            }
            let stride = opaque.stride() as usize;
            let bytes = opaque.data().unwrap();
            // Corner is Sunset ground (#090c15 -> BGRA [21, 12, 9, 255] on little-endian).
            assert_eq!(&bytes[0..4], &[21, 12, 9, 255]);
            // Center pixel sits inside the lotus petal (warm amber, red >> blue).
            let center = (60 * stride) + (80 * 4);
            let [b, _g, r, a] = [
                bytes[center],
                bytes[center + 1],
                bytes[center + 2],
                bytes[center + 3],
            ];
            assert_eq!(a, 255);
            assert!(
                r > 180 && r > b + 100,
                "center pixel should be warm lotus amber: r={r} b={b}"
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::os::Channel;

    #[test]
    fn only_immediate_power_verbs_cover_before_ic_runs_and_update_apply_waits_for_reboot_line() {
        for verb in [
            Verb::Reboot,
            Verb::Recovery,
            Verb::Shutdown,
            Verb::Rollback { apply: true },
        ] {
            assert!(should_cover_at_start(verb), "{verb:?}");
        }
        for verb in [
            Verb::Update { apply: false },
            Verb::Update { apply: true },
            Verb::Rollback { apply: false },
            Verb::Channel(Channel::Stable),
        ] {
            assert!(!should_cover_at_start(verb), "{verb:?}");
        }
        assert!(line_starts_reboot(
            Verb::Update { apply: true },
            "intentic: staged 2026.12.30; rebooting into it."
        ));
        assert!(line_starts_reboot(
            Verb::Update { apply: true },
            "intentic: rebooting now."
        ));
        assert!(!line_starts_reboot(
            Verb::Update { apply: true },
            "downloading the newest OS image…"
        ));
        assert!(!line_starts_reboot(
            Verb::Update { apply: false },
            "rebooting now."
        ));
    }

    #[test]
    fn fade_easing_starts_clear_rises_monotonically_and_settles_opaque() {
        assert_eq!(ease_out_cubic(0, FADE_MS), 0.0);
        assert_eq!(ease_out_cubic(FADE_MS, FADE_MS), 1.0);
        assert_eq!(ease_out_cubic(FADE_MS + 50, FADE_MS), 1.0);
        assert_eq!(ease_out_cubic(0, 0), 1.0);
        let mid = ease_out_cubic(FADE_MS / 2, FADE_MS);
        // OutCubic is past halfway (0.875) at t = 0.5.
        assert!(mid > 0.8 && mid < 0.95, "mid={mid}");
    }
}
