//! THE APP'S OWN FILE PICKER (2026-12-05). Every place the app asks the reader for a folder or a file goes through
//! [`pick`]: on Intentic OS (and in its kiosk session) the app draws the picker itself, in a card of its own look over
//! the window that asked (windows/picker_card.rs, `src/picker/FilePicker.vue`); everywhere else it is the system's own
//! dialog, exactly as before. The callers are first_task.rs (the first task's folder), local.rs (Open folder / Open file
//! from the tray, a window's link verb and its folder menu), project.rs (a hosted sandbox's folder with nothing parked)
//! and `pick_path` below (Devices' sync folder, src/device/sync.ts).
//!
//! _(Until 2026-12-05) Intentic OS showed GTK3's stock "Select Folder" dialog (Recent, Home, Other Locations): the only
//! window on that screen not drawn in the app's look._
//!
//! The card reads the disk through [`list`] and [`places`] and answers with `picker_answer`. A listing hides dot files
//! unless asked, follows a symbolic link to say what it points to and marks one that leads nowhere (missing, or a loop)
//! rather than failing on it, and a folder it cannot read comes back as a [`Refusal`] the page words, never a panic.

use std::cmp::Ordering;
use std::ffi::OsStr;
use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::UNIX_EPOCH;

use serde::Serialize;
use tauri::{AppHandle, Manager, Webview, WebviewWindow, Window};
use tauri_plugin_dialog::DialogExt;

/// What a pick is for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Want {
    Folder,
    File,
}

/// One pick: what it is for, the words over it, and the window it is about (the system's dialog is owned by it, the
/// app's card stands over it).
pub struct Ask {
    pub want: Want,
    pub title: Option<String>,
    pub parent: Option<Window>,
    /// Whether several files may be the answer.
    pub many: bool,
}

impl Ask {
    pub fn new(want: Want) -> Ask {
        Ask {
            want,
            title: None,
            parent: None,
            many: false,
        }
    }

    pub fn titled(mut self, title: impl Into<String>) -> Ask {
        self.title = Some(title.into());
        self
    }

    pub fn over(mut self, parent: Option<Window>) -> Ask {
        self.parent = parent;
        self
    }

    #[cfg(target_os = "linux")]
    pub fn of_many(mut self, many: bool) -> Ask {
        self.many = many;
        self
    }
}

/// What is done with the answer: the paths chosen, one unless the ask was for many, or none when the reader chose nothing.
pub type Chosen = Box<dyn FnOnce(Vec<PathBuf>) + Send + 'static>;

/// Whether picks are drawn by the app rather than the system. Pure: `asked` is `INTENTIC_PICKER`, which a developer sets
/// to `app` to look at the card on another Linux desktop, or to `system` to have GTK's dialog back on Intentic OS.
pub fn in_app_from(linux: bool, intentic_os: bool, kiosk: bool, asked: Option<&OsStr>) -> bool {
    if !linux {
        return false;
    }
    match asked.and_then(OsStr::to_str) {
        Some("app") => true,
        Some("system") => false,
        _ => intentic_os || kiosk,
    }
}

/// [`in_app_from`] for this process: Linux only, read once.
pub fn in_app() -> bool {
    static IN_APP: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *IN_APP.get_or_init(|| {
        in_app_from(
            cfg!(target_os = "linux"),
            crate::machine::is_intentic_os(),
            crate::machine::kiosk(),
            std::env::var_os("INTENTIC_PICKER").as_deref(),
        )
    })
}

/// Ask for a folder or a file, and hand `done` the answer: the app's card on Intentic OS, the system's dialog elsewhere.
/// `done` runs once, on the main thread, as the system dialog's callback does.
pub fn pick(app: &AppHandle, ask: Ask, done: impl FnOnce(Option<PathBuf>) + Send + 'static) {
    pick_all(app, ask, move |chosen| done(chosen.into_iter().next()));
}

/// [`pick`], with every path of an ask for many.
pub fn pick_all(app: &AppHandle, ask: Ask, done: impl FnOnce(Vec<PathBuf>) + Send + 'static) {
    if in_app() {
        crate::windows::picker_card::show(app, ask, Box::new(done));
    } else {
        system(app, ask, Box::new(done));
    }
}

/// [`pick`], awaited: for a command that answers with the path.
pub async fn pick_now(app: &AppHandle, ask: Ask) -> Option<PathBuf> {
    let (tx, rx) = std::sync::mpsc::channel();
    pick(app, ask, move |path| {
        let _ = tx.send(path);
    });
    // Off the async workers: the answer may be minutes away.
    tauri::async_runtime::spawn_blocking(move || rx.recv().ok().flatten())
        .await
        .ok()
        .flatten()
}

/// The system's own dialog, as every caller opened it before the app drew its own: also what a card that could not be
/// built falls back to (picker_card.rs).
pub(crate) fn system(app: &AppHandle, ask: Ask, done: Chosen) {
    let mut dialog = app.dialog().file();
    if let Some(title) = ask.title {
        dialog = dialog.set_title(title);
    }
    if let Some(parent) = ask.parent.as_ref() {
        dialog = dialog.set_parent(parent);
    }
    let all = move |paths: Vec<tauri_plugin_dialog::FilePath>| {
        done(
            paths
                .into_iter()
                .filter_map(|path| path.into_path().ok())
                .collect(),
        );
    };
    match ask.want {
        Want::File if ask.many => dialog.pick_files(move |paths| all(paths.unwrap_or_default())),
        Want::Folder => dialog.pick_folder(move |path| all(path.into_iter().collect())),
        Want::File => dialog.pick_file(move |path| all(path.into_iter().collect())),
    }
}

/* THE PICK WAITING FOR ITS ANSWER: one card at a time (picker_card.rs). */

struct Waiting {
    want: Want,
    done: Chosen,
}

static WAITING: Mutex<Option<Waiting>> = Mutex::new(None);

/// The card is up for this pick. A pick still held from a card that went without a word is answered with nothing first.
pub(crate) fn hold(want: Want, done: Chosen) {
    let earlier = WAITING
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .replace(Waiting { want, done });
    if let Some(earlier) = earlier {
        (earlier.done)(Vec::new());
    }
}

fn take() -> Option<Waiting> {
    WAITING
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .take()
}

/// The pick held, taken back: its card never came up (picker_card.rs), so another way must answer it.
pub(crate) fn take_done() -> Option<Chosen> {
    take().map(|waiting| waiting.done)
}

/// The card closed without an answer (its ×, Escape, the window going): nothing was chosen.
pub(crate) fn gone() {
    if let Some(waiting) = take() {
        (waiting.done)(Vec::new());
    }
}

fn waiting_want() -> Option<Want> {
    WAITING
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .as_ref()
        .map(|waiting| waiting.want)
}

/// Where the last pick of this run was made, so the next card opens there: the folder chosen, or the file's folder.
static LAST_PLACE: Mutex<Option<PathBuf>> = Mutex::new(None);

/// Where a card opens: where the last pick was made while it is still there, else the home folder.
pub(crate) fn start_of(app: &AppHandle) -> Option<PathBuf> {
    let last = LAST_PLACE
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clone();
    last.filter(|place| place.is_dir())
        .or_else(|| app.path().home_dir().ok())
}

/* WHAT THE CARD READS. */

/// What an entry is, its link followed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Folder,
    File,
    /// A device, a socket, a pipe, or a link that leads nowhere.
    Other,
}

/// One entry of a folder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub name: String,
    pub kind: Kind,
    /// Bytes, for a file.
    pub size: Option<u64>,
    /// Last changed, milliseconds since the Unix epoch.
    pub modified: Option<u64>,
    /// A symbolic link, described by what it points to.
    pub link: bool,
    /// A link whose target is missing, or which leads round in a loop.
    pub broken: bool,
}

/// A folder as the card shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Listing {
    /// The folder, absolute and without `.` or `..`, as reached: a link on the way stays the link's name, so Up goes back
    /// the way the reader came.
    pub path: String,
    /// The folder above, none at the top.
    pub parent: Option<String>,
    /// Folders first, then by name as a person sorts them (`file2` before `file10`).
    pub entries: Vec<Entry>,
    /// Hidden entries left out.
    pub hidden: usize,
    /// More entries than [`MOST_ENTRIES`]: the rest are not listed.
    pub truncated: bool,
}

/// Why a folder could not be listed: `kind` for the page's words, `detail` for the log.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Refusal {
    pub kind: RefusalKind,
    /// The path as resolved, so the page can say which, and can take a file typed into the path field.
    pub path: String,
    pub detail: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RefusalKind {
    /// Nothing there.
    Missing,
    /// There, and not this user's to read.
    Denied,
    /// A file, not a folder.
    NotFolder,
    /// Links leading round in a loop.
    Loop,
    /// Anything else the system said.
    Unreadable,
    /// An answer of the wrong kind (`picker_answer`): a file for a folder pick, or the other way round.
    WrongKind,
}

/// The most entries one listing carries: a folder of a hundred thousand files would take the card's page down with it.
pub const MOST_ENTRIES: usize = 5_000;

/// `ELOOP` where this app runs: too many links in a row, which is what a link loop answers.
fn is_loop(error: &io::Error) -> bool {
    #[cfg(target_os = "linux")]
    const ELOOP: i32 = 40;
    #[cfg(all(unix, not(target_os = "linux")))]
    const ELOOP: i32 = 62;
    #[cfg(not(unix))]
    const ELOOP: i32 = -1;
    error.raw_os_error() == Some(ELOOP)
}

fn refusal(path: &Path, error: &io::Error) -> Refusal {
    let kind = if is_loop(error) {
        RefusalKind::Loop
    } else {
        match error.kind() {
            io::ErrorKind::NotFound => RefusalKind::Missing,
            io::ErrorKind::PermissionDenied => RefusalKind::Denied,
            io::ErrorKind::NotADirectory => RefusalKind::NotFolder,
            _ => RefusalKind::Unreadable,
        }
    };
    Refusal {
        kind,
        path: shown(path),
        detail: error.to_string(),
    }
}

fn shown(path: &Path) -> String {
    path.display().to_string()
}

/// Hidden as a Linux file manager hides it: the name starts with a dot.
pub fn is_hidden(name: &str) -> bool {
    name.starts_with('.')
}

/// List `folder` (absolute, as [`resolve`] gives it): its hidden entries too when `show_hidden`.
pub fn list(folder: &Path, show_hidden: bool) -> Result<Listing, Refusal> {
    let meta = fs::metadata(folder).map_err(|error| refusal(folder, &error))?;
    if !meta.is_dir() {
        return Err(Refusal {
            kind: RefusalKind::NotFolder,
            path: shown(folder),
            detail: "not a folder".into(),
        });
    }
    let read = fs::read_dir(folder).map_err(|error| refusal(folder, &error))?;
    let mut entries = Vec::new();
    let mut hidden = 0;
    let mut truncated = false;
    for entry in read {
        // One entry gone between the listing and its look (deleted meanwhile) is one entry fewer, not a failed folder.
        let Ok(entry) = entry else { continue };
        // A name that is not UTF-8 could not be handed back as the path the page names it by.
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if !show_hidden && is_hidden(&name) {
            hidden += 1;
            continue;
        }
        if entries.len() == MOST_ENTRIES {
            truncated = true;
            break;
        }
        entries.push(entry_of(&entry, name));
    }
    entries.sort_by(order);
    Ok(Listing {
        path: shown(folder),
        parent: folder.parent().map(shown),
        entries,
        hidden,
        truncated,
    })
}

/// One entry, its link followed once by the system: a missing target or a loop is a broken link, not an error.
fn entry_of(entry: &fs::DirEntry, name: String) -> Entry {
    let link = entry
        .file_type()
        .map(|kind| kind.is_symlink())
        .unwrap_or(false);
    let meta = if link {
        fs::metadata(entry.path())
    } else {
        entry.metadata()
    };
    match meta {
        Ok(meta) => {
            let kind = if meta.is_dir() {
                Kind::Folder
            } else if meta.is_file() {
                Kind::File
            } else {
                Kind::Other
            };
            Entry {
                name,
                kind,
                size: (kind == Kind::File).then_some(meta.len()),
                modified: meta
                    .modified()
                    .ok()
                    .and_then(|at| at.duration_since(UNIX_EPOCH).ok())
                    .map(|since| u64::try_from(since.as_millis()).unwrap_or(u64::MAX)),
                link,
                broken: false,
            }
        }
        Err(_) => Entry {
            name,
            kind: Kind::Other,
            size: None,
            modified: None,
            link,
            broken: link,
        },
    }
}

/// Folders first, then by name as a person reads it: case aside, and a run of digits as the number it spells.
fn order(one: &Entry, other: &Entry) -> Ordering {
    let folder = |entry: &Entry| entry.kind != Kind::Folder;
    folder(one)
        .cmp(&folder(other))
        .then_with(|| natural(&one.name, &other.name))
        .then_with(|| one.name.cmp(&other.name))
}

/// `file2` before `file10`, `Apple` beside `apple`. Pure.
pub fn natural(one: &str, other: &str) -> Ordering {
    let (mut a, mut b) = (one.chars().peekable(), other.chars().peekable());
    loop {
        match (a.peek().copied(), b.peek().copied()) {
            (None, None) => return Ordering::Equal,
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(x), Some(y)) if x.is_ascii_digit() && y.is_ascii_digit() => {
                let take = |chars: &mut std::iter::Peekable<std::str::Chars>| {
                    let mut digits = String::new();
                    while let Some(digit) = chars.peek().copied().filter(char::is_ascii_digit) {
                        digits.push(digit);
                        chars.next();
                    }
                    digits
                };
                let (x, y) = (take(&mut a), take(&mut b));
                let (xs, ys) = (x.trim_start_matches('0'), y.trim_start_matches('0'));
                let by_number = xs.len().cmp(&ys.len()).then_with(|| xs.cmp(ys));
                if by_number != Ordering::Equal {
                    return by_number;
                }
            }
            (Some(x), Some(y)) => {
                let by_letter = x.to_lowercase().cmp(y.to_lowercase());
                if by_letter != Ordering::Equal {
                    return by_letter;
                }
                a.next();
                b.next();
            }
        }
    }
}

/// What the reader typed or pressed, as an absolute path without `.` or `..`: `~` is the home folder, a relative path
/// is taken from the folder shown (`from`), else from home. `..` is undone by name, as a shell's `cd` does, so going up
/// from a folder reached through a link goes back to where the link was. None when there is nothing to start from. Pure.
pub fn resolve(typed: &str, from: Option<&Path>, home: Option<&Path>) -> Option<PathBuf> {
    let typed = typed.trim();
    let raw = if typed.is_empty() {
        from.or(home)?.to_path_buf()
    } else if typed == "~" {
        home?.to_path_buf()
    } else if let Some(rest) = typed.strip_prefix("~/") {
        home?.join(rest)
    } else {
        let typed = Path::new(typed);
        if typed.is_absolute() {
            typed.to_path_buf()
        } else {
            from.or(home)?.join(typed)
        }
    };
    Some(lexical(&raw))
}

/// `raw` without `.` and with each `..` taking off the name before it, never above the root. Pure.
fn lexical(raw: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for part in raw.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out
}

/* WHERE A PICK CAN START: the places down the card's side. */

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PlaceKind {
    Home,
    /// A removable drive, mounted (os_settings.rs watches them on Intentic OS).
    Drive,
    /// The whole file system, `/`.
    Computer,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Place {
    pub kind: PlaceKind,
    /// The drive's label, model or device; empty for home and the file system, which the page names.
    pub name: String,
    pub path: String,
}

/// Home, each removable drive that is mounted, and the file system. Pure: the drives are `(name, mounted at)`.
pub fn places_of(home: Option<&Path>, drives: &[(String, PathBuf)]) -> Vec<Place> {
    let mut places = Vec::new();
    if let Some(home) = home {
        places.push(Place {
            kind: PlaceKind::Home,
            name: String::new(),
            path: shown(home),
        });
    }
    for (name, at) in drives {
        places.push(Place {
            kind: PlaceKind::Drive,
            name: name.clone(),
            path: shown(at),
        });
    }
    if cfg!(unix) {
        places.push(Place {
            kind: PlaceKind::Computer,
            name: String::new(),
            path: "/".into(),
        });
    }
    places
}

/// What the card opens with: where it starts, what it is for, and the words over it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Card {
    pub want: Want,
    pub many: bool,
    pub title: Option<String>,
    pub start: Option<String>,
}

impl Card {
    pub fn of(ask: &Ask, start: Option<&Path>) -> Card {
        Card {
            want: ask.want,
            many: ask.many,
            title: ask.title.clone(),
            start: start.map(shown),
        }
    }
}

/* THE CARD'S COMMANDS, granted to the picker window alone (capabilities/picker.json). */

/// The places down the card's side.
#[tauri::command]
pub fn picker_places(app: AppHandle) -> Vec<Place> {
    let home = app.path().home_dir().ok();
    places_of(home.as_deref(), &crate::seams::screen().drives())
}

/// A folder for the card: `path` as typed or pressed, taken from `from` when relative. Off the main thread, since a
/// network mount that has gone away can hold a read for the system's whole timeout.
#[tauri::command]
pub async fn picker_list(
    app: AppHandle,
    path: String,
    from: Option<String>,
    hidden: Option<bool>,
) -> Result<Listing, Refusal> {
    let home = app.path().home_dir().ok();
    let Some(folder) = resolve(&path, from.as_deref().map(Path::new), home.as_deref()) else {
        return Err(Refusal {
            kind: RefusalKind::Missing,
            path,
            detail: "no folder to start from".into(),
        });
    };
    tauri::async_runtime::spawn_blocking(move || list(&folder, hidden.unwrap_or(false)))
        .await
        .map_err(|error| Refusal {
            kind: RefusalKind::Unreadable,
            path: String::new(),
            detail: format!("the listing stopped: {error}"),
        })?
}

/// Whether `path` is what a pick for `want` may answer with. Pure but for the one look at the disk.
fn answer_fits(want: Want, path: &Path) -> Result<(), Refusal> {
    let meta = fs::metadata(path).map_err(|error| refusal(path, &error))?;
    let fits = match want {
        Want::Folder => meta.is_dir(),
        Want::File => meta.is_file(),
    };
    if fits {
        Ok(())
    } else {
        Err(Refusal {
            kind: RefusalKind::WrongKind,
            path: shown(path),
            detail: format!(
                "not a {}",
                if want == Want::Folder {
                    "folder"
                } else {
                    "file"
                }
            ),
        })
    }
}

/// The card's answer: the folder or files chosen, or none for nothing. One of the wrong kind, or gone meanwhile, is
/// refused and the card stays up to say so; otherwise the card closes and the pick's caller has its answer.
#[tauri::command]
pub fn picker_answer(window: WebviewWindow, paths: Vec<String>) -> Result<(), Refusal> {
    let chosen: Vec<PathBuf> = paths.iter().map(|path| lexical(Path::new(path))).collect();
    if let Some(want) = waiting_want() {
        for path in &chosen {
            answer_fits(want, path)?;
        }
    }
    let waiting = take();
    let _ = window.destroy();
    if let Some(chosen) = chosen.first() {
        let place = if chosen.is_dir() {
            Some(chosen.clone())
        } else {
            chosen.parent().map(Path::to_path_buf)
        };
        *LAST_PLACE.lock().unwrap_or_else(PoisonError::into_inner) = place;
    }
    if let Some(waiting) = waiting {
        (waiting.done)(chosen);
    }
    Ok(())
}

/// A folder or a file for a page of the app's own (Devices' sync folder, src/device/sync.ts), in place of plugin-dialog's
/// `open`: the app's card over the page's window on Intentic OS; elsewhere the system's dialog as `open` showed it, owned
/// by the page's window on Windows and macOS and by none on Linux.
#[tauri::command]
pub async fn pick_path(
    app: AppHandle,
    webview: Webview,
    folder: bool,
    title: Option<String>,
) -> Option<String> {
    let owned = in_app() || cfg!(any(windows, target_os = "macos"));
    let mut ask = Ask::new(if folder { Want::Folder } else { Want::File })
        .over(owned.then(|| webview.window()));
    ask.title = title;
    pick_now(&app, ask).await.map(|path| shown(&path))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A folder of this test's own under the system's temp dir, removed when the test ends.
    struct Scratch(PathBuf);

    impl Scratch {
        fn new(name: &str) -> Scratch {
            let path = std::env::temp_dir().join(format!(
                "intentic-picker-{name}-{}-{}",
                std::process::id(),
                uuid::Uuid::new_v4()
            ));
            fs::create_dir_all(&path).unwrap();
            Scratch(path)
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                // A folder a test locked would keep its contents from being removed.
                for entry in fs::read_dir(&self.0).into_iter().flatten().flatten() {
                    let _ = fs::set_permissions(entry.path(), fs::Permissions::from_mode(0o755));
                }
            }
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn names(listing: &Listing) -> Vec<&str> {
        listing
            .entries
            .iter()
            .map(|entry| entry.name.as_str())
            .collect()
    }

    /// A folder lists folders first, each side by name as a person reads it, with a file's size and every entry's time.
    #[test]
    fn a_folder_lists_folders_first_by_name() {
        let scratch = Scratch::new("normal");
        fs::create_dir(scratch.0.join("src")).unwrap();
        fs::create_dir(scratch.0.join("Docs")).unwrap();
        fs::write(scratch.0.join("file10.txt"), b"ten").unwrap();
        fs::write(scratch.0.join("file2.txt"), b"two!").unwrap();
        fs::write(scratch.0.join("README.md"), b"").unwrap();

        let listing = list(&scratch.0, false).unwrap();
        assert_eq!(
            names(&listing),
            ["Docs", "src", "file2.txt", "file10.txt", "README.md"]
        );
        assert_eq!(listing.path, scratch.0.display().to_string());
        assert_eq!(
            listing.parent.as_deref(),
            scratch
                .0
                .parent()
                .map(|parent| parent.display().to_string())
                .as_deref()
        );
        assert_eq!(listing.hidden, 0);
        assert!(!listing.truncated);
        let two = &listing.entries[2];
        assert_eq!(
            (two.kind, two.size, two.link, two.broken),
            (Kind::File, Some(4), false, false)
        );
        assert!(two.modified.is_some_and(|at| at > 0));
        let docs = &listing.entries[0];
        assert_eq!((docs.kind, docs.size), (Kind::Folder, None));
    }

    /// Dot files are left out and counted unless asked for.
    #[test]
    fn hidden_entries_are_left_out_unless_asked() {
        let scratch = Scratch::new("hidden");
        fs::create_dir(scratch.0.join(".git")).unwrap();
        fs::write(scratch.0.join(".env"), b"KEY=1").unwrap();
        fs::write(scratch.0.join("main.rs"), b"fn main() {}").unwrap();

        let quiet = list(&scratch.0, false).unwrap();
        assert_eq!(names(&quiet), ["main.rs"]);
        assert_eq!(quiet.hidden, 2);

        let all = list(&scratch.0, true).unwrap();
        assert_eq!(names(&all), [".git", ".env", "main.rs"]);
        assert_eq!(all.hidden, 0);
    }

    /// A folder this user may not read is refused as denied, a missing one as missing, and a file as not a folder.
    #[cfg(unix)]
    #[test]
    fn a_folder_that_cannot_be_read_is_refused_not_panicked() {
        use std::os::unix::fs::PermissionsExt;
        let scratch = Scratch::new("denied");
        let locked = scratch.0.join("locked");
        fs::create_dir(&locked).unwrap();
        fs::write(locked.join("secret"), b"").unwrap();
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();
        // What the system says is named for the page, whoever runs the test.
        let at = Path::new("/somewhere");
        let said = |error: io::Error| refusal(at, &error).kind;
        assert_eq!(
            said(io::ErrorKind::PermissionDenied.into()),
            RefusalKind::Denied
        );
        assert_eq!(said(io::ErrorKind::NotFound.into()), RefusalKind::Missing);
        assert_eq!(
            said(io::ErrorKind::NotADirectory.into()),
            RefusalKind::NotFolder
        );
        assert_eq!(
            said(io::Error::other("disk on fire")),
            RefusalKind::Unreadable
        );
        // Root reads anything: the refusal on disk can only be seen by an ordinary user.
        if fs::read_dir(&locked).is_err() {
            let refused = list(&locked, false).unwrap_err();
            assert_eq!(refused.kind, RefusalKind::Denied);
            assert_eq!(refused.path, locked.display().to_string());
        }
        // Its parent still lists it, as a folder.
        let parent = list(&scratch.0, false).unwrap();
        assert_eq!(parent.entries[0].kind, Kind::Folder);

        assert_eq!(
            list(&scratch.0.join("nowhere"), false).unwrap_err().kind,
            RefusalKind::Missing
        );
        fs::write(scratch.0.join("plain.txt"), b"").unwrap();
        assert_eq!(
            list(&scratch.0.join("plain.txt"), false).unwrap_err().kind,
            RefusalKind::NotFolder
        );
    }

    /// A link is described by what it points to; one to nowhere and a loop are broken links in the listing, and a loop
    /// asked for directly is refused as a loop.
    #[cfg(unix)]
    #[test]
    fn links_are_followed_and_a_loop_is_named_not_followed_forever() {
        use std::os::unix::fs::symlink;
        let scratch = Scratch::new("links");
        fs::create_dir(scratch.0.join("real")).unwrap();
        fs::write(scratch.0.join("real").join("inside.txt"), b"hi").unwrap();
        symlink(scratch.0.join("real"), scratch.0.join("to-real")).unwrap();
        symlink(
            scratch.0.join("real").join("inside.txt"),
            scratch.0.join("to-file"),
        )
        .unwrap();
        symlink(scratch.0.join("gone"), scratch.0.join("dangling")).unwrap();
        symlink(scratch.0.join("loop-b"), scratch.0.join("loop-a")).unwrap();
        symlink(scratch.0.join("loop-a"), scratch.0.join("loop-b")).unwrap();
        symlink(scratch.0.join("self"), scratch.0.join("self")).unwrap();

        let listing = list(&scratch.0, false).unwrap();
        let entry = |name: &str| {
            listing
                .entries
                .iter()
                .find(|entry| entry.name == name)
                .unwrap()
                .clone()
        };
        let to_real = entry("to-real");
        assert_eq!(
            (to_real.kind, to_real.link, to_real.broken),
            (Kind::Folder, true, false)
        );
        let to_file = entry("to-file");
        assert_eq!(
            (to_file.kind, to_file.size, to_file.link),
            (Kind::File, Some(2), true)
        );
        for broken in ["dangling", "loop-a", "loop-b", "self"] {
            let entry = entry(broken);
            assert_eq!(
                (entry.kind, entry.link, entry.broken),
                (Kind::Other, true, true),
                "{broken}"
            );
        }
        // The linked folder lists as itself, under the name it was reached by.
        let through = list(&scratch.0.join("to-real"), false).unwrap();
        assert_eq!(names(&through), ["inside.txt"]);
        assert_eq!(
            through.path,
            scratch.0.join("to-real").display().to_string()
        );

        assert_eq!(
            list(&scratch.0.join("loop-a"), false).unwrap_err().kind,
            RefusalKind::Loop
        );
        assert_eq!(
            list(&scratch.0.join("self"), false).unwrap_err().kind,
            RefusalKind::Loop
        );
    }

    #[test]
    fn a_typed_path_resolves_from_home_or_the_folder_shown() {
        let home = Path::new("/home/ada");
        let here = Path::new("/home/ada/code");
        let at = |typed: &str| resolve(typed, Some(here), Some(home)).unwrap();
        assert_eq!(at(""), here);
        assert_eq!(at("~"), home);
        assert_eq!(at("~/Documents"), Path::new("/home/ada/Documents"));
        assert_eq!(at("shop"), Path::new("/home/ada/code/shop"));
        assert_eq!(at("../Downloads/./x"), Path::new("/home/ada/Downloads/x"));
        assert_eq!(
            at("/run/media/ada/STICK/"),
            Path::new("/run/media/ada/STICK")
        );
        assert_eq!(at("/../.."), Path::new("/"));
        assert_eq!(
            resolve("shop", None, Some(home)).unwrap(),
            Path::new("/home/ada/shop")
        );
        assert_eq!(resolve("~", Some(here), None), None);
        assert_eq!(resolve("", None, None), None);
    }

    #[test]
    fn names_sort_as_a_person_reads_them() {
        let mut names = ["file10", "File2", "file1", "apple", "Banana", "file02b"];
        names.sort_by(|one, other| natural(one, other));
        assert_eq!(
            names,
            ["apple", "Banana", "file1", "File2", "file02b", "file10"]
        );
    }

    #[test]
    fn the_places_are_home_the_drives_and_the_file_system() {
        let places = places_of(
            Some(Path::new("/home/ada")),
            &[("STICK".into(), PathBuf::from("/run/media/ada/STICK"))],
        );
        let kinds: Vec<_> = places
            .iter()
            .map(|place| (place.kind, place.path.as_str()))
            .collect();
        assert_eq!(
            kinds,
            [
                (PlaceKind::Home, "/home/ada"),
                (PlaceKind::Drive, "/run/media/ada/STICK"),
                (PlaceKind::Computer, "/"),
            ]
        );
        assert_eq!(places[1].name, "STICK");
    }

    /// Drawn by the app on Intentic OS and in its kiosk session, on Linux only, and as a developer asks.
    #[test]
    fn the_app_draws_the_picker_on_intentic_os_only() {
        let app = Some(OsStr::new("app"));
        let system = Some(OsStr::new("system"));
        assert!(in_app_from(true, true, false, None));
        assert!(in_app_from(true, false, true, None));
        assert!(!in_app_from(true, false, false, None));
        assert!(in_app_from(true, false, false, app));
        assert!(!in_app_from(true, true, true, system));
        // Windows and macOS keep the system's dialog whatever is set.
        assert!(!in_app_from(false, true, true, app));
    }

    /// An answer of the wrong kind is refused, so a folder pick never answers with a file.
    #[test]
    fn an_answer_must_be_what_was_asked_for() {
        let scratch = Scratch::new("answer");
        let file = scratch.0.join("notes.md");
        fs::write(&file, b"").unwrap();
        assert!(answer_fits(Want::Folder, &scratch.0).is_ok());
        assert_eq!(
            answer_fits(Want::Folder, &file).unwrap_err().kind,
            RefusalKind::WrongKind
        );
        assert!(answer_fits(Want::File, &file).is_ok());
        assert_eq!(
            answer_fits(Want::File, &scratch.0).unwrap_err().kind,
            RefusalKind::WrongKind
        );
        assert_eq!(
            answer_fits(Want::File, &scratch.0.join("gone"))
                .unwrap_err()
                .kind,
            RefusalKind::Missing
        );
    }
}
