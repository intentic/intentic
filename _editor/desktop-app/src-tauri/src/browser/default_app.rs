//! Intentic Browser as the system's browser: the one place links from other programs open. Asked for by the person's own
//! press and never at an install or a launch, since on Linux an entry that merely lists http may be made the default by
//! itself (main.desktop says how), which would take a person's browser from them unasked.

use tauri::AppHandle;

/// The program the system starts: the AppImage's own file where there is one, whose mounted copy is gone by the next start.
fn program() -> Result<String, String> {
    let path = std::env::var_os("APPIMAGE")
        .map(std::path::PathBuf::from)
        .map_or_else(std::env::current_exe, Ok)
        .map_err(|error| error.to_string())?;
    path.into_os_string()
        .into_string()
        .map_err(|_| "Intentic is in a folder whose name the system cannot be given.".to_string())
}

#[cfg(target_os = "linux")]
mod system {
    use super::program;
    use crate::desktop_entry::{quoted_arg, string_value};
    use tauri::{AppHandle, Manager};

    /// The id of the browser's entry, the package's (linux/intentic-browser.desktop) and this one alike, so the person's
    /// own stands in for the package's.
    const ENTRY: &str = "intentic-browser.desktop";
    /// The package's icon, for a copy no package installed (an AppImage).
    const ICON: &[u8] = include_bytes!("../../icons/browser.png");

    /// The person's own entry, which unlike the package's says it opens web links. None for a path no entry can carry. Pure.
    pub(super) fn entry(program: &str) -> Option<String> {
        Some(format!(
            "[Desktop Entry]\n\
             Type=Application\n\
             Name=Intentic Browser\n\
             GenericName=Web Browser\n\
             TryExec={}\n\
             Exec={} {} %u\n\
             StartupWMClass={}\n\
             Icon=intentic-browser\n\
             Terminal=false\n\
             Categories=Network;WebBrowser;\n\
             MimeType=x-scheme-handler/http;x-scheme-handler/https;text/html;\n",
            string_value(program)?,
            quoted_arg(program)?,
            crate::browser::ARG,
            super::super::identity::CLASS,
        ))
    }

    fn xdg_settings(args: &[&str]) -> Result<String, String> {
        let done = std::process::Command::new("xdg-settings")
            .args(args)
            .stdin(std::process::Stdio::null())
            .output()
            .map_err(|error| format!("This desktop's settings could not be reached: {error}"))?;
        if done.status.success() {
            Ok(String::from_utf8_lossy(&done.stdout).trim().to_string())
        } else {
            Err(format!(
                "This desktop did not change its browser: {}",
                String::from_utf8_lossy(&done.stderr).trim()
            ))
        }
    }

    pub fn is_default() -> bool {
        xdg_settings(&["get", "default-web-browser"]).is_ok_and(|entry| entry == ENTRY)
    }

    pub fn make_default(app: &AppHandle) -> Result<(), String> {
        let entry = entry(&program()?)
            .ok_or("Intentic is in a folder whose name the system cannot be given.")?;
        let data = app.path().data_dir().map_err(|error| error.to_string())?;
        let put = |folder: &str, name: &str, bytes: &[u8]| {
            let folder = data.join(folder);
            std::fs::create_dir_all(&folder)
                .and_then(|()| std::fs::write(folder.join(name), bytes))
                .map_err(|error| {
                    format!("Intentic Browser could not be added to this desktop: {error}")
                })
        };
        put("icons/hicolor/256x256/apps", "intentic-browser.png", ICON)?;
        put("applications", ENTRY, entry.as_bytes())?;
        xdg_settings(&["set", "default-web-browser", ENTRY]).map(|_| ())
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn the_entry_opens_links_with_the_browsers_own_argument() {
            let entry = entry("/opt/In tentic/app").unwrap();
            assert!(
                entry.contains("Exec=\"/opt/In tentic/app\" --browser %u\n"),
                "{entry}"
            );
            assert!(entry.contains("x-scheme-handler/https;"));
        }
    }
}

#[cfg(windows)]
mod system {
    use super::program;
    use tauri::AppHandle;
    use windows::core::{HSTRING, PCWSTR};
    use windows::Win32::System::Registry::{
        RegGetValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ, RRF_RT_REG_SZ,
    };

    const NAME: &str = "Intentic Browser";
    const PROG_ID: &str = "IntenticBrowserHTML";

    fn write(key: &str, name: &str, value: &str) -> Result<(), String> {
        let data: Vec<u16> = value.encode_utf16().chain([0]).collect();
        let bytes = u32::try_from(data.len() * 2).map_err(|error| error.to_string())?;
        // SAFETY: the strings and the data outlive the call, and `bytes` is the data's own size, its ending zero included.
        unsafe {
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                &HSTRING::from(key),
                &HSTRING::from(name),
                REG_SZ.0,
                Some(data.as_ptr().cast()),
                bytes,
            )
        }
        .ok()
        .map_err(|error| format!("Windows did not take the browser: {error}"))
    }

    fn read(key: &str, name: &str) -> Option<String> {
        let mut data = [0u16; 256];
        let mut bytes = u32::try_from(std::mem::size_of_val(&data)).ok()?;
        // SAFETY: `bytes` is the buffer's size going in and what was written coming out; RRF_RT_REG_SZ ends it with a zero.
        unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                &HSTRING::from(key),
                &HSTRING::from(name),
                RRF_RT_REG_SZ,
                None,
                Some(data.as_mut_ptr().cast()),
                Some(&mut bytes),
            )
            .ok()
            .ok()?;
            PCWSTR(data.as_ptr()).to_string().ok()
        }
    }

    pub fn is_default() -> bool {
        read(
            r"Software\Microsoft\Windows\Shell\Associations\UrlAssociations\https\UserChoice",
            "ProgId",
        )
        .as_deref()
            == Some(PROG_ID)
    }

    /// Everything Windows reads of a browser, under the person's own hive, so nothing asks for an administrator. The
    /// uninstaller takes it away (installer-hooks.nsh).
    pub(super) fn entries(program: &str) -> Vec<(String, &'static str, String)> {
        let client = format!(r"Software\Clients\StartMenuInternet\{NAME}");
        let capabilities = format!(r"{client}\Capabilities");
        let class = format!(r"Software\Classes\{PROG_ID}");
        let icon = super::super::identity::icon(program);
        let mut entries = vec![
            (class.clone(), "", format!("{NAME} Document")),
            (format!(r"{class}\DefaultIcon"), "", icon.clone()),
            (
                format!(r"{class}\shell\open\command"),
                "",
                format!("\"{program}\" {} \"%1\"", crate::browser::ARG),
            ),
            (client.clone(), "", NAME.into()),
            (format!(r"{client}\DefaultIcon"), "", icon.clone()),
            (
                format!(r"{client}\shell\open\command"),
                "",
                format!("\"{program}\" {}", crate::browser::ARG),
            ),
            (capabilities.clone(), "ApplicationName", NAME.into()),
            (capabilities.clone(), "ApplicationIcon", icon),
            (
                capabilities.clone(),
                "ApplicationDescription",
                "Browse the web on this computer.".into(),
            ),
            (
                format!(r"{capabilities}\StartMenu"),
                "StartMenuInternet",
                NAME.into(),
            ),
            (
                r"Software\RegisteredApplications".into(),
                NAME,
                capabilities.clone(),
            ),
        ];
        for scheme in ["http", "https"] {
            entries.push((
                format!(r"{capabilities}\URLAssociations"),
                scheme,
                PROG_ID.into(),
            ));
        }
        for extension in [".htm", ".html"] {
            entries.push((
                format!(r"{capabilities}\FileAssociations"),
                extension,
                PROG_ID.into(),
            ));
        }
        entries
    }

    pub fn make_default(app: &AppHandle) -> Result<(), String> {
        for (key, name, value) in entries(&program()?) {
            write(&key, name, &value)?;
        }
        // Only the person may choose it, in Windows' own page for this very program.
        use tauri_plugin_opener::OpenerExt;
        app.opener()
            .open_url(
                "ms-settings:defaultapps?registeredAppUser=Intentic%20Browser",
                None::<&str>,
            )
            .map_err(|error| error.to_string())
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
mod system {
    pub fn is_default() -> bool {
        false
    }
    pub fn make_default(_app: &tauri::AppHandle) -> Result<(), String> {
        let _ = super::program;
        Err("Intentic Browser cannot be made the default here yet.".into())
    }
}

pub fn is_default() -> bool {
    system::is_default()
}

pub fn make_default(app: &AppHandle) -> Result<(), String> {
    system::make_default(app)
}
