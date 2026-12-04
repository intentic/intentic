/* WHERE LINUX SENDS intentic:// LINKS: the entry the package installed, and a per-user one only where there is none
 * (2026-12-04).
 *
 * The deep-link plugin's `register_all` used to run on every launch: it wrote
 * `~/.local/share/applications/intentic-desktop-handler.desktop` and made it `x-scheme-handler/intentic`'s default in
 * `~/.config/mimeapps.list`. A deb or rpm already sends the scheme to the `Intentic.desktop` it installs (main.desktop),
 * so on those the per-user pair did nothing but outlive the package: its removal keeps out of home folders
 * (linux/after-remove.sh), and after `apt remove` a link went on starting a `/usr/bin/intentic-desktop` that was gone.
 * Measured on Ubuntu 24.04 GNOME, where an AppImage extracted under /tmp had also left one naming
 * `/tmp/squashfs-root/…`.
 *
 * So a launch of an installed copy (the first `Intentic.desktop` a desktop would read handles the scheme and starts
 * this very program) takes the per-user handler away, with its lines in mimeapps.list. Any other launch (an AppImage,
 * a build run from its folder) writes one naming the AppImage file or the program, with `TryExec=` naming the same
 * path, so a desktop ignores it once that copy is deleted (desktop_entry.rs). Each launch rewrites one that names some
 * other copy, which makes the copy last started the one links reach, as the plugin did.
 *
 * Windows keeps the plugin's registration (lib.rs): an HKCU key per scheme, which its uninstaller takes away. */

#![cfg_attr(not(target_os = "linux"), allow(dead_code))]

use std::path::{Path, PathBuf};

/// The per-user entry, by the name the deep-link plugin gave it (`<program>-handler.desktop`), so a launch finds the
/// one an earlier release wrote.
pub const HANDLER: &str = "intentic-desktop-handler.desktop";

/// The package's own entry (main.desktop). The dock's badge finds the app by this name too (badge.rs).
const INSTALLED: &str = "Intentic.desktop";

/// The type a desktop looks a link's handler up by.
const SCHEME: &str = "x-scheme-handler/intentic";

/// The folders a desktop reads entries and associations from, as the XDG Base Directory spec has them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Dirs {
    /// `$XDG_DATA_HOME`, `~/.local/share` when unset.
    pub data_home: PathBuf,
    /// `$XDG_DATA_DIRS`, `/usr/local/share:/usr/share` when unset.
    pub data_dirs: Vec<PathBuf>,
    /// `$XDG_CONFIG_HOME`, `~/.config` when unset.
    pub config_home: PathBuf,
}

impl Dirs {
    /// From the variables as given. A relative path in any of them is one the spec says to ignore. Pure.
    pub fn from(
        home: Option<&Path>,
        data_home: Option<&std::ffi::OsStr>,
        data_dirs: Option<&std::ffi::OsStr>,
        config_home: Option<&std::ffi::OsStr>,
    ) -> Option<Self> {
        let absolute = |value: Option<&std::ffi::OsStr>| {
            value.map(PathBuf::from).filter(|path| path.is_absolute())
        };
        let data_dirs: Vec<PathBuf> = data_dirs
            .map(|value| {
                std::env::split_paths(value)
                    .filter(|path| path.is_absolute())
                    .collect()
            })
            .unwrap_or_default();
        Some(Self {
            data_home: match absolute(data_home) {
                Some(path) => path,
                None => home?.join(".local/share"),
            },
            data_dirs: if data_dirs.is_empty() {
                vec![
                    PathBuf::from("/usr/local/share"),
                    PathBuf::from("/usr/share"),
                ]
            } else {
                data_dirs
            },
            config_home: match absolute(config_home) {
                Some(path) => path,
                None => home?.join(".config"),
            },
        })
    }

    fn applications(&self) -> PathBuf {
        self.data_home.join("applications")
    }

    fn handler(&self) -> PathBuf {
        self.applications().join(HANDLER)
    }

    /// Every mimeapps.list a handler's lines may be in: the one desktops write, and the deprecated one beside the
    /// entries that some older tools still write.
    fn mimeapps(&self) -> [PathBuf; 2] {
        [
            self.config_home.join("mimeapps.list"),
            self.applications().join("mimeapps.list"),
        ]
    }
}

/// Whether an installed entry sends links to `exe`: it names the scheme, is not hidden, its program is there, and
/// its `Exec` starts this very program (looked for on `path_var` when it names no folder, as `intentic-desktop %U`
/// does). Pure but for asking the file system where the program is.
pub fn installed_handles_links(
    contents: &str,
    exe: &Path,
    path_var: Option<&std::ffi::OsStr>,
) -> bool {
    use crate::desktop_entry::{program, program_present, resolve, same_file, value};
    let names_scheme = value(contents, "MimeType")
        .is_some_and(|types| types.split(';').any(|kind| kind.trim() == SCHEME));
    let hidden = value(contents, "Hidden") == Some("true");
    let starts_exe = value(contents, "Exec")
        .and_then(program)
        .and_then(|program| resolve(&program, path_var))
        .is_some_and(|found| same_file(&found, exe));
    names_scheme && !hidden && starts_exe && program_present(contents, path_var)
}

/// The per-user handler starting `target`, the program or the AppImage file. None for a path no entry can carry. Pure.
pub fn handler_entry(target: &str) -> Option<String> {
    use crate::desktop_entry::{quoted_arg, string_value};
    Some(format!(
        "[Desktop Entry]\n\
         Type=Application\n\
         Name=Intentic\n\
         TryExec={}\n\
         Exec={} %u\n\
         Terminal=false\n\
         MimeType={SCHEME};\n\
         NoDisplay=true\n",
        string_value(target)?,
        quoted_arg(target)?
    ))
}

/// The handler's id taken out of the scheme's lines, in every group (`[Default Applications]`, `[Added Associations]`),
/// and a line left naming nothing dropped. None when it named the handler nowhere. Pure.
pub fn without_handler(mimeapps: &str) -> Option<String> {
    let mut changed = false;
    let mut out = String::with_capacity(mimeapps.len());
    for line in mimeapps.split_inclusive('\n') {
        let Some((key, value)) = line.trim_end_matches(['\n', '\r']).split_once('=') else {
            out.push_str(line);
            continue;
        };
        if key.trim() != SCHEME {
            out.push_str(line);
            continue;
        }
        let ids: Vec<&str> = value
            .split(';')
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .collect();
        if !ids.contains(&HANDLER) {
            out.push_str(line);
            continue;
        }
        changed = true;
        let kept: Vec<&str> = ids.into_iter().filter(|id| *id != HANDLER).collect();
        if !kept.is_empty() {
            out.push_str(&format!("{}={};\n", key.trim(), kept.join(";")));
        }
    }
    changed.then_some(out)
}

/// The handler as the scheme's first default in `[Default Applications]`, the group and the file made where missing.
/// None when it already is. Pure.
pub fn with_handler_default(mimeapps: &str) -> Option<String> {
    let mut out = String::with_capacity(mimeapps.len() + 80);
    let mut in_defaults = false;
    let mut saw_defaults = false;
    let mut written = false;
    let line_for = |rest: &[&str]| {
        let mut ids = vec![HANDLER];
        ids.extend(rest.iter().copied().filter(|id| *id != HANDLER));
        format!("{SCHEME}={};\n", ids.join(";"))
    };
    for line in mimeapps.split_inclusive('\n') {
        let bare = line.trim_end_matches(['\n', '\r']);
        let trimmed = bare.trim();
        if trimmed.starts_with('[') {
            // Leaving the defaults group without having met the scheme: its line goes at the group's end.
            if in_defaults && !written {
                out.push_str(&line_for(&[]));
                written = true;
            }
            in_defaults = trimmed == "[Default Applications]";
            saw_defaults |= in_defaults;
            out.push_str(bare);
            out.push('\n');
            continue;
        }
        if in_defaults && !written {
            if let Some((key, value)) = bare.split_once('=') {
                if key.trim() == SCHEME {
                    let ids: Vec<&str> = value
                        .split(';')
                        .map(str::trim)
                        .filter(|id| !id.is_empty())
                        .collect();
                    if ids.first() == Some(&HANDLER) {
                        return None;
                    }
                    out.push_str(&line_for(&ids));
                    written = true;
                    continue;
                }
            }
        }
        out.push_str(line);
    }
    if !written {
        if !out.is_empty() && !out.ends_with('\n') {
            out.push('\n');
        }
        if !saw_defaults {
            if !out.is_empty() {
                out.push('\n');
            }
            out.push_str("[Default Applications]\n");
        }
        out.push_str(&line_for(&[]));
    }
    Some(out)
}

/// Put the handler where it belongs for this launch, off the calling thread: it reads a few small files and may start
/// `update-desktop-database`, which a window should not wait for.
#[cfg(target_os = "linux")]
pub fn settle() {
    std::thread::spawn(|| {
        if let Err(problem) = settle_now() {
            eprintln!(
                "intentic: the intentic:// link handler could not be put in place: {problem}"
            );
        }
    });
}

#[cfg(target_os = "linux")]
fn settle_now() -> Result<(), String> {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let dirs = Dirs::from(
        home.as_deref(),
        std::env::var_os("XDG_DATA_HOME").as_deref(),
        std::env::var_os("XDG_DATA_DIRS").as_deref(),
        std::env::var_os("XDG_CONFIG_HOME").as_deref(),
    )
    .ok_or("no home folder")?;
    let path_var = std::env::var_os("PATH");
    let appimage = std::env::var_os("APPIMAGE").filter(|path| !path.is_empty());
    let exe = std::env::current_exe().map_err(|error| error.to_string())?;
    let installed = appimage.is_none()
        && installed_entry(&dirs)
            .is_some_and(|contents| installed_handles_links(&contents, &exe, path_var.as_deref()));
    if installed {
        take_away(&dirs)
    } else {
        let target = appimage.map_or(exe, PathBuf::from);
        put_in_place(&dirs, &target.to_string_lossy())
    }
}

/// The `Intentic.desktop` a desktop reads: the first in `$XDG_DATA_HOME`, then each of `$XDG_DATA_DIRS`.
#[cfg(target_os = "linux")]
fn installed_entry(dirs: &Dirs) -> Option<String> {
    std::iter::once(&dirs.data_home)
        .chain(&dirs.data_dirs)
        .find_map(|dir| std::fs::read_to_string(dir.join("applications").join(INSTALLED)).ok())
}

#[cfg(target_os = "linux")]
fn take_away(dirs: &Dirs) -> Result<(), String> {
    let handler = dirs.handler();
    let removed = match std::fs::remove_file(&handler) {
        Ok(()) => true,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => false,
        Err(error) => return Err(format!("{}: {error}", handler.display())),
    };
    for list in dirs.mimeapps() {
        if let Some(edited) = std::fs::read_to_string(&list)
            .ok()
            .as_deref()
            .and_then(without_handler)
        {
            std::fs::write(&list, edited)
                .map_err(|error| format!("{}: {error}", list.display()))?;
        }
    }
    if removed {
        refresh_cache(&dirs.applications());
    }
    Ok(())
}

#[cfg(target_os = "linux")]
fn put_in_place(dirs: &Dirs, target: &str) -> Result<(), String> {
    let entry =
        handler_entry(target).ok_or_else(|| format!("{target} cannot be written into an entry"))?;
    let handler = dirs.handler();
    let changed = std::fs::read_to_string(&handler).ok().as_deref() != Some(entry.as_str());
    if changed {
        std::fs::create_dir_all(dirs.applications())
            .map_err(|error| format!("{}: {error}", dirs.applications().display()))?;
        std::fs::write(&handler, &entry)
            .map_err(|error| format!("{}: {error}", handler.display()))?;
    }
    let list = &dirs.mimeapps()[0];
    let current = std::fs::read_to_string(list).unwrap_or_default();
    if let Some(edited) = with_handler_default(&current) {
        std::fs::create_dir_all(&dirs.config_home)
            .map_err(|error| format!("{}: {error}", dirs.config_home.display()))?;
        std::fs::write(list, edited).map_err(|error| format!("{}: {error}", list.display()))?;
    }
    if changed {
        refresh_cache(&dirs.applications());
    }
    Ok(())
}

/// The folder's mimeinfo.cache written again, so "Open With" lists and KDE see the entry come or go. Where
/// `update-desktop-database` is not installed nothing needs it: a default in mimeapps.list is read without it.
#[cfg(target_os = "linux")]
fn refresh_cache(applications: &Path) {
    let _ = std::process::Command::new("update-desktop-database")
        .arg(applications)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_folders_are_the_xdg_ones_with_their_defaults() {
        let dirs = Dirs::from(Some(Path::new("/home/ann")), None, None, None).unwrap();
        assert_eq!(dirs.data_home, PathBuf::from("/home/ann/.local/share"));
        assert_eq!(
            dirs.data_dirs,
            [
                PathBuf::from("/usr/local/share"),
                PathBuf::from("/usr/share")
            ]
        );
        assert_eq!(dirs.config_home, PathBuf::from("/home/ann/.config"));
        assert_eq!(
            dirs.handler(),
            PathBuf::from("/home/ann/.local/share/applications/intentic-desktop-handler.desktop")
        );

        let set = Dirs::from(
            Some(Path::new("/home/ann")),
            Some("/data".as_ref()),
            Some("relative:/opt/share".as_ref()),
            Some("cfg".as_ref()),
        )
        .unwrap();
        assert_eq!(set.data_home, PathBuf::from("/data"));
        assert_eq!(set.data_dirs, [PathBuf::from("/opt/share")]);
        // A relative XDG_CONFIG_HOME is one the spec says to ignore.
        assert_eq!(set.config_home, PathBuf::from("/home/ann/.config"));
        assert_eq!(Dirs::from(None, None, None, None), None);
    }

    #[test]
    fn the_handler_is_skipped_once_its_program_is_gone() {
        let entry = handler_entry("/home/ann/Apps/Intentic 1.2.AppImage").unwrap();
        assert!(
            entry.contains("\nTryExec=/home/ann/Apps/Intentic 1.2.AppImage\n"),
            "{entry}"
        );
        assert!(
            entry.contains("\nExec=\"/home/ann/Apps/Intentic 1.2.AppImage\" %u\n"),
            "{entry}"
        );
        assert!(
            entry.contains("\nMimeType=x-scheme-handler/intentic;\n"),
            "{entry}"
        );
        assert_eq!(handler_entry("bad\npath"), None);
    }

    /// The installed entry counts when it names the scheme and starts this program, by name on PATH as the deb's does.
    #[test]
    fn the_installed_entry_counts_only_when_it_starts_this_program() {
        let dir = std::env::temp_dir().join(format!("intentic-link-test-{}", std::process::id()));
        let bin = dir.join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        let exe = bin.join("intentic-desktop");
        std::fs::write(&exe, "").unwrap();
        let other = dir.join("squashfs-root/usr/bin/intentic-desktop");
        std::fs::create_dir_all(other.parent().unwrap()).unwrap();
        std::fs::write(&other, "").unwrap();
        let path_var = std::ffi::OsString::from(bin.as_os_str());
        let path_var = Some(path_var.as_os_str());

        let deb = "[Desktop Entry]\nExec=intentic-desktop %U\nName=Intentic\nType=Application\n\
                   MimeType=x-scheme-handler/intentic;\n";
        assert!(installed_handles_links(deb, &exe, path_var));
        // Another copy (an AppImage's program, a build in its folder) is not the one the entry starts.
        assert!(!installed_handles_links(deb, &other, path_var));
        // 1.437.0's entry named the documents and folders too; the scheme is what counts.
        assert!(installed_handles_links(
            &deb.replace(
                "x-scheme-handler/intentic;",
                "text/plain;x-scheme-handler/intentic;inode/directory;"
            ),
            &exe,
            path_var
        ));
        assert!(!installed_handles_links(
            &deb.replace("x-scheme-handler/intentic;", "text/plain;"),
            &exe,
            path_var
        ));
        assert!(!installed_handles_links(
            &format!("{deb}Hidden=true\n"),
            &exe,
            path_var
        ));
        // Nothing on PATH by that name: nothing the desktop could start.
        assert!(!installed_handles_links(deb, &exe, None));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn taking_the_handler_away_leaves_every_other_line() {
        // What xdg-mime wrote for 1.437.0, beside lines of the person's own.
        let list =
            "[Default Applications]\nx-scheme-handler/intentic=intentic-desktop-handler.desktop\n\
                    text/html=firefox.desktop\n\n[Added Associations]\n\
                    x-scheme-handler/intentic=intentic-desktop-handler.desktop;Intentic.desktop;\n";
        assert_eq!(
            without_handler(list).as_deref(),
            Some(
                "[Default Applications]\ntext/html=firefox.desktop\n\n[Added Associations]\n\
                 x-scheme-handler/intentic=Intentic.desktop;\n"
            )
        );
        assert_eq!(
            without_handler("[Default Applications]\ntext/html=firefox.desktop\n"),
            None
        );
        assert_eq!(without_handler(""), None);
    }

    #[test]
    fn the_handler_becomes_the_default_once() {
        assert_eq!(
            with_handler_default("").as_deref(),
            Some("[Default Applications]\nx-scheme-handler/intentic=intentic-desktop-handler.desktop;\n")
        );
        let theirs = "[Added Associations]\ntext/plain=gedit.desktop;\n";
        assert_eq!(
            with_handler_default(theirs).as_deref(),
            Some(
                "[Added Associations]\ntext/plain=gedit.desktop;\n\n[Default Applications]\n\
                 x-scheme-handler/intentic=intentic-desktop-handler.desktop;\n"
            )
        );
        let other = "[Default Applications]\nx-scheme-handler/intentic=Intentic.desktop\n\
                     text/html=firefox.desktop\n[Added Associations]\ntext/plain=gedit.desktop;\n";
        assert_eq!(
            with_handler_default(other).as_deref(),
            Some(
                "[Default Applications]\n\
                 x-scheme-handler/intentic=intentic-desktop-handler.desktop;Intentic.desktop;\n\
                 text/html=firefox.desktop\n[Added Associations]\ntext/plain=gedit.desktop;\n"
            )
        );
        let no_line = "[Default Applications]\ntext/html=firefox.desktop\n[Added Associations]\n";
        assert_eq!(
            with_handler_default(no_line).as_deref(),
            Some(
                "[Default Applications]\ntext/html=firefox.desktop\n\
                 x-scheme-handler/intentic=intentic-desktop-handler.desktop;\n[Added Associations]\n"
            )
        );
        // Already the default, as the plugin's xdg-mime wrote it: nothing to write.
        assert_eq!(
            with_handler_default(
                "[Default Applications]\nx-scheme-handler/intentic=intentic-desktop-handler.desktop\n"
            ),
            None
        );
    }
}
