use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::AppHandle;

use crate::scripts;

/* THE MACHINE AGENT IN THE TRAY: a row while this device's `intentic-machine` loop does not answer, and none otherwise.
 * What it serves, that none is installed (an ordinary state) and the ones in this computer's other environments are This
 * computer's to say, where the row leads. */

/// The row's words.
pub const NOT_RESPONDING: &str = "Machine agent is not responding";

/// How often the row is refreshed where the tray cannot say it is about to be looked at (Linux: the appindicator tells
/// the app nothing when its menu opens). Status is a local process spawn (the agent asks Mutagen about its sessions),
/// so it is cheap but not free; the facts it reports move in minutes.
const REFRESH_EVERY: Duration = Duration::from_secs(60);

/// Where the tray says it is about to be looked at (Windows, macOS: the pointer on its icon, a press on it), the row is
/// read then, and not again within this, however the pointer comes and goes.
const LOOKED_AT_MOST: Duration = Duration::from_secs(10);

async fn refresh(app: &AppHandle) {
    let probe = tauri::async_runtime::spawn_blocking(scripts::sync_report)
        .await
        .unwrap_or_else(|error| Err(error.to_string()));
    crate::tray::offer(app, crate::tray::Row::Agent, probe.is_err());
}

/// Keep the row current. First probe straight away: the menu can be opened within seconds of login. Then again whenever the reader is about to look at it
/// ([`about_to_look`]); only where the tray never says so, on a timer. (2026-12-07) It was a spawn every minute
/// everywhere, for the life of the process, menu open or not.
///
/// Not where the app is the screen, which has no tray to look at (Intentic OS, whose sway.conf says `tray_output none`).
/// There every read also asked what keeps the passwords for its state, which ends once nobody asked for two minutes: so it
/// never ended (2026-12-31).
pub fn start(app: &AppHandle) {
    if crate::machine::kiosk() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        refresh(&app).await;
        if cfg!(target_os = "linux") {
            // allow(product-polling): libappindicator tells the app nothing when its menu opens, and the agent has no change stream; once a minute, as before, only on Linux
            loop {
                tokio::time::sleep(REFRESH_EVERY).await;
                refresh(&app).await;
            }
        }
    });
}

/// The tray says its menu may open next (lib.rs: the pointer on its icon, a press on it): the row is read again, unless
/// it was read within [`LOOKED_AT_MOST`].
pub fn about_to_look(app: &AppHandle) {
    static LAST: Mutex<Option<Instant>> = Mutex::new(None);
    if !due(
        &mut LAST
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner),
        Instant::now(),
    ) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        refresh(&app).await;
    });
}

/// Whether a look at `now` reads the row again, after the last one at `last` (which it then becomes). Pure but for `last`.
fn due(last: &mut Option<Instant>, now: Instant) -> bool {
    if last.is_some_and(|at| now.saturating_duration_since(at) < LOOKED_AT_MOST) {
        return false;
    }
    *last = Some(now);
    true
}

#[cfg(test)]
mod tests {
    use super::{due, LOOKED_AT_MOST};
    use std::time::{Duration, Instant};

    #[test]
    fn a_pointer_that_comes_and_goes_reads_the_row_once_in_a_while() {
        let start = Instant::now();
        let mut last = None;
        assert!(due(&mut last, start));
        assert!(!due(&mut last, start + Duration::from_secs(1)));
        assert!(due(&mut last, start + LOOKED_AT_MOST));
    }
}
