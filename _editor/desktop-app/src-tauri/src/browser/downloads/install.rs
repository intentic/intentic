//! AN APP'S INSTALLER AMONG THEM (2026-12-31): a press on one installs the app, where on any other file it opens a tab. On
//! Intentic OS the sandbox the PC came with is where apps are, and has the person's Downloads too (filed.rs), so its page asks
//! what is to be done with the file. Elsewhere the system installs what is its own, and asks what it asks of a program from
//! the web: the mark the engine leaves on one is Windows' to read, and nothing here answers for it.

use super::{filed, name_of, Download, State};
use std::path::Path;
use tauri::AppHandle;

/// What Windows starts, or its own App Installer takes.
const OF_WINDOWS: [&str; 6] = ["exe", "msi", "msix", "msixbundle", "appx", "appxbundle"];
/// What a Linux desktop's software centre takes.
const OF_LINUX: [&str; 4] = ["deb", "rpm", "flatpak", "flatpakref"];
/// What else the sandbox's page has an answer to (the web's models/install/installers.ts), if only that it is for a Mac.
const OF_THE_REST: [&str; 7] = ["appimage", "dmg", "pkg", "run", "sh", "bundle", "snap"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum By {
    /// The sandbox this computer came with, by what it knows the file as.
    Sandbox(String),
    System,
}

/// Who installs the app in a file called `name`; `there` is what that sandbox knows it as, where it has it. Pure.
fn who(name: &str, there: Option<String>, is_windows: bool) -> Option<By> {
    let kind = Path::new(name).extension()?.to_str()?.to_lowercase();
    let is_in = |kinds: &[&str]| kinds.contains(&kind.as_str());
    let own: &[&str] = if is_windows { &OF_WINDOWS } else { &OF_LINUX };
    match there {
        Some(there) => (is_in(&OF_WINDOWS) || is_in(&OF_LINUX) || is_in(&OF_THE_REST))
            .then_some(By::Sandbox(there)),
        None => is_in(own).then_some(By::System),
    }
}

/// Who installs the app in `one`; none where a press on it opens it.
pub(super) fn by(one: &Download) -> Option<By> {
    if one.state != State::Done {
        return None;
    }
    let there = filed::known_as(one);
    if there.is_none() && !one.file.exists() {
        return None;
    }
    who(&name_of(&one.file), there, cfg!(windows))
}

/// Has it installed, from window `label`.
pub(super) fn run(app: &AppHandle, label: &str, file: &Path, by: &By) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    match by {
        By::Sandbox(there) => filed::show_install(app, label, there),
        By::System => app
            .opener()
            .open_path(file.to_string_lossy(), None::<&str>)
            .map_err(|error| {
                eprintln!("intentic: a downloaded installer could not be started: {error}");
                "Your system did not open that installer.".into()
            }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_sandbox_that_has_the_file_is_asked_and_else_the_system_for_what_is_its_own() {
        let there = || Some("pc:7/a.exe".to_string());
        let sandbox = Some(By::Sandbox("pc:7/a.exe".into()));
        for name in ["Setup.EXE", "a.msi", "a.deb", "a.rpm", "a.AppImage", "a.sh"] {
            assert_eq!(who(name, there(), false), sandbox, "{name}");
        }
        for name in ["plan.pdf", "exe", "photos.zip", ".deb"] {
            assert_eq!(who(name, there(), false), None, "{name}");
            assert_eq!(who(name, None, true), None, "{name}");
        }
        assert_eq!(who("Setup.exe", None, true), Some(By::System));
        assert_eq!(who("Setup.exe", None, false), None);
        assert_eq!(who("a.deb", None, false), Some(By::System));
        assert_eq!(who("a.deb", None, true), None);
        // Read by whoever would run it, and no desktop's to install.
        assert_eq!(who("a.sh", None, false), None);
    }
}
