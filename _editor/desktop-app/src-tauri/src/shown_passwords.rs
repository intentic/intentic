//! A PASSWORD THAT CAN BE READ ON THE SCREEN, said to what keeps the last minutes of it on Intentic OS (`ic os past`), which
//! then keeps nothing of any screen and takes back what it just kept: a file in the session's `unseen` folder named by this
//! process's number, there for as long as there is one.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use tauri::{AppHandle, WebviewWindow};

/// Where there is one: a page of the browser's engine or a window of the app's, and which document in it.
static SHOWN: Mutex<BTreeSet<(String, String)>> = Mutex::new(BTreeSet::new());

/// The document `part` of `place` shows one, or none any more.
pub fn says(place: &str, part: &str, shown: bool) {
    change(|all| {
        let one = (place.to_string(), part.to_string());
        if shown {
            all.insert(one);
        } else {
            all.remove(&one);
        }
    });
}

/// `place` is gone, with all that was in it.
pub fn over(place: &str) {
    change(|all| all.retain(|(of, _)| of != place));
}

fn change(how: impl FnOnce(&mut BTreeSet<(String, String)>)) {
    let mut all = SHOWN.lock().unwrap_or_else(PoisonError::into_inner);
    let before = all.is_empty();
    how(&mut all);
    // Under the lock, so that two that change it at once leave the file as the later one says.
    if all.is_empty() != before {
        if let Some(sign) = sign() {
            if let Err(error) = put(&sign, !all.is_empty()) {
                eprintln!("intentic: that a password is on the screen could not be said: {error}");
            }
        }
    }
}

fn sign() -> Option<PathBuf> {
    if !crate::machine::is_intentic_os() {
        return None;
    }
    let session = std::env::var_os("XDG_RUNTIME_DIR").filter(|session| !session.is_empty())?;
    let dir = Path::new(&session).join("unseen");
    Some(dir.join(std::process::id().to_string()))
}

fn put(sign: &Path, shown: bool) -> std::io::Result<()> {
    if shown {
        if let Some(dir) = sign.parent() {
            std::fs::create_dir_all(dir)?;
        }
        return std::fs::write(sign, "");
    }
    match std::fs::remove_file(sign) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

/// What watches a document for one (`_devices/page-looks/src/shown`). None where nothing keeps the screen, and where the app
/// is served by the dev server, which its bundle is not in.
pub fn script(app: &AppHandle) -> Option<String> {
    if !crate::machine::is_intentic_os() {
        return None;
    }
    let asset = app.asset_resolver().get("page/shown.js".into())?;
    std::str::from_utf8(asset.bytes()).ok().map(str::to_string)
}

/// The same for a window of the app's own, which the browser's engine does not draw: it says it by [`password_shown`].
pub fn script_of_own(app: &AppHandle) -> String {
    let says = "globalThis.intenticShownSay = (said) => void window.__TAURI_INTERNALS__.invoke('password_shown', { shown: JSON.parse(said).shown });";
    script(app).map_or_else(String::new, |script| format!("{says}\n{script}"))
}

/// One of the app's own windows says it of itself.
#[tauri::command]
pub fn password_shown(window: WebviewWindow, shown: bool) {
    says(window.label(), "", shown);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_sign_is_there_for_as_long_as_there_is_one() {
        let dir = std::env::temp_dir().join(format!("intentic-unseen-{}", std::process::id()));
        let sign = dir.join("unseen").join("7");
        put(&sign, true).unwrap();
        put(&sign, true).unwrap();
        assert!(sign.exists());
        put(&sign, false).unwrap();
        put(&sign, false).unwrap();
        assert!(!sign.exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_page_that_goes_takes_what_all_its_frames_showed_with_it() {
        says("page 1", "a", true);
        says("page 1", "b", true);
        says("page 2", "a", true);
        over("page 1");
        let left = SHOWN.lock().unwrap().clone();
        assert_eq!(
            left.into_iter().collect::<Vec<_>>(),
            [("page 2".into(), "a".into())]
        );
        says("page 2", "a", false);
        assert!(SHOWN.lock().unwrap().is_empty());
    }
}
