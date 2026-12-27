//! LINKS FROM OTHER PROGRAMS, where the browser was made this computer's default while the app offered that (2026-12-22 to
//! 2026-12-27). That was the person's choice and it stands: links go on opening here. What goes is the program of its own
//! it was chosen as. On Windows the installer does the same (installer-hooks.nsh `INTENTIC_ONE_PROGRAM`).

use std::path::Path;
use tauri::{AppHandle, Manager};

/// The entry the app wrote into the person's own applications, which is what the system calls its default browser.
const ENTRY: &str = "intentic-browser.desktop";
/// The picture that entry had.
const ICON: &str = "icons/hicolor/256x256/apps/intentic-browser.png";

/// What `entry` is from now on: it opens links as before, by the app's own name, and no menu lists it. Pure.
fn joined(entry: &str) -> String {
    let is_its_own = |line: &&str| {
        let key = line.split('=').next().unwrap_or_default();
        ["Name", "GenericName", "Icon", "StartupWMClass", "NoDisplay"].contains(&key)
    };
    let mut kept: Vec<&str> = entry.lines().filter(|line| !is_its_own(line)).collect();
    kept.extend(["Name=Intentic", "Icon=intentic-desktop", "NoDisplay=true"]);
    kept.join("\n") + "\n"
}

/// The entry the system opens links with; none where it does not say.
fn default_browser() -> Option<String> {
    let said = std::process::Command::new("xdg-settings")
        .args(["get", "default-web-browser"])
        .stdin(std::process::Stdio::null())
        .output()
        .ok()
        .filter(|said| said.status.success())?;
    let entry = String::from_utf8_lossy(&said.stdout).trim().to_string();
    (!entry.is_empty()).then_some(entry)
}

/// The entry under `data` hidden while `default` is it or unknown, and gone once another program is.
fn settle_in(data: &Path, default: Option<&str>) -> std::io::Result<()> {
    let file = data.join("applications").join(ENTRY);
    if default.is_some_and(|default| default != ENTRY) {
        std::fs::remove_file(&file)?;
    } else {
        let entry = std::fs::read_to_string(&file)?;
        let joined = joined(&entry);
        if joined != entry {
            std::fs::write(&file, joined)?;
        }
    }
    let icon = data.join(ICON);
    if icon.is_file() {
        std::fs::remove_file(icon)?;
    }
    Ok(())
}

/// At each launch, off its thread: a computer that never had the entry is asked nothing.
pub fn settle(app: &AppHandle) {
    let Ok(data) = app.path().data_dir() else {
        return;
    };
    if !data.join("applications").join(ENTRY).is_file() {
        return;
    }
    std::thread::spawn(move || {
        if let Err(error) = settle_in(&data, default_browser().as_deref()) {
            eprintln!("intentic: the browser's old entry stays as it was: {error}");
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    /// What the app wrote while it offered this.
    const WROTE: &str = "[Desktop Entry]\nType=Application\nName=Intentic Browser\nGenericName=Web Browser\n\
        TryExec=/opt/app\nExec=/opt/app --browser %u\nStartupWMClass=intentic-browser\nIcon=intentic-browser\n\
        Terminal=false\nCategories=Network;WebBrowser;\n\
        MimeType=x-scheme-handler/http;x-scheme-handler/https;text/html;\n";

    fn with_entry() -> PathBuf {
        let data = std::env::temp_dir().join(format!("intentic-default-{}", uuid::Uuid::new_v4()));
        for (file, content) in [(format!("applications/{ENTRY}"), WROTE), (ICON.into(), "")] {
            let file = data.join(file);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, content).unwrap();
        }
        data
    }

    #[test]
    fn a_default_goes_on_opening_links_with_no_program_of_its_own_to_see() {
        for default in [Some(ENTRY), None] {
            let data = with_entry();
            settle_in(&data, default).unwrap();
            let file = data.join("applications").join(ENTRY);
            let entry = std::fs::read_to_string(&file).unwrap();
            assert!(entry.contains("\nExec=/opt/app --browser %u\n"), "{entry}");
            assert!(entry.contains("x-scheme-handler/https;"), "{entry}");
            assert!(entry.contains("\nNoDisplay=true\n"), "{entry}");
            assert!(!entry.contains("Intentic Browser"), "{entry}");
            assert!(!data.join(ICON).exists());
            // The next launch finds it as this one left it.
            settle_in(&data, default).unwrap();
            assert_eq!(std::fs::read_to_string(&file).unwrap(), entry);
            std::fs::remove_dir_all(data).unwrap();
        }
    }

    #[test]
    fn once_another_browser_is_the_default_nothing_of_it_is_left() {
        let data = with_entry();
        settle_in(&data, Some("firefox.desktop")).unwrap();
        assert!(!data.join("applications").join(ENTRY).exists());
        assert!(!data.join(ICON).exists());
        std::fs::remove_dir_all(data).unwrap();
    }
}
