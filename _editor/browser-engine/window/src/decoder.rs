//! PROTECTED VIDEO (Netflix, Disney+ and most others that rent films). It is played by Google's decoder, Widevine, which is
//! not ours to hand out: the engine fetches it from Google by itself, into the folder of the profiles, and keeps it up to
//! date there. Linux puts it in place only before the first page has a process, so one that came meanwhile plays from the
//! next start on, which the app offers where a site asks (its browser/engine/protected.rs).
//!
//! The engine looks for it a minute after it starts, and then not for hours, which on a new PC, whose network is still to be
//! chosen, is a day without. Until it is there it is asked for from the start, and again.

use crate::ui::later;
use cef::*;
use std::path::PathBuf;

/// What Google calls it, and the file in its folder that names the one there is.
const WIDEVINE: &str = "oimompecagnajdejgnnjijobebaeigek";
const THERE: &str = "WidevineCdm/latest-component-updated-widevine-cdm";

/// The engine takes a moment to know what it may ask for.
const FIRST: i64 = 2_000;
const LONGEST: i64 = 10 * 60_000;

wrap_component_update_callback! {
    struct Answered {
        there: PathBuf,
        waited: i64,
    }

    impl ComponentUpdateCallback {
        fn on_complete(&self, _component_id: Option<&CefString>, _error: ComponentUpdateError) {
            again(self.there.clone(), self.waited);
        }
    }
}

/// Has it fetched into `home`, the folder of the profiles, unless it is there.
pub fn fetch(home: &std::path::Path) {
    ask_after(FIRST, home.join(THERE));
}

fn again(there: PathBuf, waited: i64) {
    ask_after((waited * 2).min(LONGEST), there);
}

fn ask_after(wait: i64, there: PathBuf) {
    if there.exists() {
        return;
    }
    later(wait, move || {
        if there.exists() {
            return;
        }
        let Some(updater) = component_updater_get() else {
            return again(there, wait);
        };
        updater.update(
            Some(&CefString::from(WIDEVINE)),
            ComponentUpdatePriority::FOREGROUND,
            Some(&mut Answered::new(there, wait)),
        );
    });
}
