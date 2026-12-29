//! WHAT THE BROWSER KEEPS, PUT AWAY AND BROUGHT BACK on Intentic OS (2026-12-29): a backup, the same browser on a second PC,
//! and the move to it. The sign-ins are in an account that no program of the person's can read (container.rs), so it is the
//! system that makes the file and takes one in (`_hosts/os/base/vault/vault.blood`), sealed with this PC's recovery key.
//! The app adds what it keeps of the browser itself ([`OURS`]), and says where the file goes and which one comes back.
//!
//! One that comes back is taken up as the app and the browser start again ([`settle`]). What was there before stays beside
//! it for a week, the system's part and the app's.

use super::super::{before_update, downloads, save, Browser};
use super::container;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufRead, Read};
use std::os::fd::AsRawFd;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::{AppHandle, Manager};

const EXTENSION: &str = "intentic-browser";

/// How such a file begins (sealed.blood), and more than its label is long.
const FIRST: &str = "intentic-browser 1\n";
const LABEL_ROOM: u64 = 4096;

/// What the app keeps of the browser, in its folder: this goes along.
const OURS: [&str; 10] = [
    "accounts.json",
    "blocker.json",
    "history.json",
    "icons.json",
    "looks.json",
    "permissions.json",
    "reading",
    "scripts",
    "session.json",
    "translate.json",
];
/// And this is about this PC alone: its files, its agents.
const THIS_PCS: [&str; 3] = ["activity.json", "agents.json", "downloads.json"];

/// What came back, until the app starts, and what was there before it.
const BROUGHT: &str = "brought";
const BEFORE: &str = "before";
/// In [`BROUGHT`] when nothing is to come back, nor to stay.
const FORGET: &str = ".forget";

/// As long as the system keeps its part.
const BEFORE_FOR: Duration = Duration::from_secs(7 * 86_400);

/// A drive that is plugged in, as the command that asks was told of it (os.rs).
#[derive(Debug)]
pub struct Place {
    pub device: String,
    pub name: String,
    pub is_writable: bool,
    /// Where it is open to read, for an answer that looks at what is on it ([`Asks::looks`]).
    pub at: Option<PathBuf>,
}

#[derive(Debug, Deserialize)]
#[serde(
    tag = "asks",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Asks {
    /// When the newest backup was made, whether there is a before to go back to, and which drives one can go on.
    Kept,
    /// The backups among the downloads and on the drives plugged in.
    Found,
    /// Onto `drive`, or among the downloads. `when` is the moment as the person's clock shows it, for the file's name.
    BackUp {
        drive: Option<String>,
        when: String,
    },
    Restore {
        path: PathBuf,
    },
    Undo,
    Remove,
    /// Shows the recovery key of the backups on the system's own screen, where the disk has none that is shown elsewhere.
    Key,
}

impl Asks {
    /// Whether the drives are to be open for it.
    pub fn looks(&self) -> bool {
        matches!(self, Asks::Found | Asks::Restore { .. })
    }
}

/// What the system says of it.
#[derive(Debug, Deserialize)]
struct Kept {
    at: u64,
    drive: String,
    before: bool,
    key: bool,
}

/// What a backup says of itself.
#[derive(Debug, PartialEq, Deserialize)]
struct Label {
    from: String,
    at: u64,
}

#[derive(Debug, PartialEq, Serialize)]
struct Backup {
    path: PathBuf,
    /// The PC it was made on, by its model; empty where that has none.
    from: String,
    at: u64,
    /// What the drive it is on is called; none for one among the downloads.
    drive: Option<String>,
}

/// Does what is asked. An error is a word the page has a sentence for: `busy`, `damaged`, `drive`, `full`, `key`, `newer`,
/// or anything else.
pub async fn answer(app: AppHandle, asks: Asks, places: Vec<Place>) -> Result<Value, String> {
    match asks {
        Asks::Kept => {
            let kept: Kept = away(|| told(&json!({ "asks": "kept" }))).await?;
            let drives: Vec<Value> = places
                .iter()
                .filter(|place| place.is_writable)
                .map(|place| json!({ "device": place.device, "name": place.name }))
                .collect();
            Ok(json!({
                "at": (kept.at > 0).then_some(kept.at),
                "drive": (!kept.drive.is_empty()).then_some(kept.drive),
                "before": kept.before,
                "key": kept.key,
                "drives": drives,
            }))
        }
        Asks::Found => away(move || Ok(json!(found(&app, &places)))).await,
        Asks::BackUp { drive, when } => {
            away(move || back_up(&app, drive.as_deref(), &when)).await?;
            Ok(Value::Null)
        }
        Asks::Restore { path } => {
            away(move || {
                // One of those it was shown, and no other file.
                let shown = found(&app, &places);
                if !shown.iter().any(|backup| backup.path == path) {
                    return Err(io::Error::other("damaged"));
                }
                restore(&app, &path)
            })
            .await?;
            Ok(Value::Null)
        }
        Asks::Undo => {
            away(move || undo(&app)).await?;
            Ok(Value::Null)
        }
        Asks::Remove => {
            away(move || remove(&app)).await?;
            Ok(Value::Null)
        }
        Asks::Key => away(|| told(&json!({ "asks": "key" }))).await,
    }
}

async fn away<T: Send + 'static>(
    work: impl FnOnce() -> io::Result<T> + Send + 'static,
) -> Result<T, String> {
    let done = tauri::async_runtime::spawn_blocking(work).await;
    let done = done.map_err(|error| error.to_string())?;
    done.map_err(|error| {
        eprintln!("intentic: the browser's backup: {error}");
        error.to_string()
    })
}

/// What the system answers, however long it takes: a stick may be slow, and a person at the key's screen too.
fn told<T: DeserializeOwned>(asked: &Value) -> io::Result<T> {
    let mut line = String::new();
    container::ask(asked)?.read_line(&mut line)?;
    let said: Value = serde_json::from_str(&line)?;
    if let Some(why) = said.get("no").and_then(Value::as_str) {
        return Err(io::Error::other(why.to_string()));
    }
    Ok(serde_json::from_value(said)?)
}

fn folder(app: &AppHandle) -> io::Result<PathBuf> {
    let profile = &app.state::<Browser>().profile;
    let folder = profile.parent().map(Path::to_path_buf);
    folder.ok_or_else(|| io::Error::other("the browser has no folder"))
}

/// The newest first.
fn found(app: &AppHandle, places: &[Place]) -> Vec<Backup> {
    let mut all = Vec::new();
    if let Some(downloads) = downloads::folder(app, false) {
        all.extend(among(&downloads, None));
    }
    for place in places {
        if let Some(at) = &place.at {
            all.extend(among(at, Some(&place.name)));
        }
    }
    all.sort_by_key(|backup| std::cmp::Reverse(backup.at));
    all
}

fn among(folder: &Path, drive: Option<&str>) -> Vec<Backup> {
    let entries = fs::read_dir(folder).into_iter().flatten().flatten();
    let files = entries.map(|entry| entry.path()).filter(|path| {
        path.extension().is_some_and(|kind| kind == EXTENSION)
            && path.symlink_metadata().is_ok_and(|file| file.is_file())
    });
    files
        .filter_map(|path| {
            let Label { from, at } = label(File::open(&path).ok()?)?;
            let drive = drive.map(str::to_string);
            Some(Backup {
                path,
                from,
                at,
                drive,
            })
        })
        .collect()
}

fn label(file: impl Read) -> Option<Label> {
    let mut start = String::new();
    let mut file = io::BufReader::new(file.take(LABEL_ROOM));
    file.read_line(&mut start).ok()?;
    if start != FIRST {
        return None;
    }
    start.clear();
    file.read_line(&mut start).ok()?;
    serde_json::from_str(&start).ok()
}

/// What a backup made at `when` is called: `Browser 2026-12-29 14.05.intentic-browser`.
fn called(when: &str) -> io::Result<String> {
    let is_plain = |sign: char| sign.is_ascii_digit() || " -.".contains(sign);
    if when.is_empty() || when.len() > 20 || !when.chars().all(is_plain) {
        return Err(io::Error::other("no moment"));
    }
    Ok(format!("Browser {when}.{EXTENSION}"))
}

fn back_up(app: &AppHandle, drive: Option<&str>, when: &str) -> io::Result<()> {
    let name = called(when)?;
    save(app, false);
    let folder = folder(app)?;
    let pack = folder.join("pack");
    let done = pack_into(&folder, &pack).and_then(|()| {
        let ours = File::open(&pack)?;
        let ours = ours.as_raw_fd();
        if let Some(drive) = drive {
            return told::<Value>(
                &json!({ "asks": "backup", "app": ours, "drive": drive, "name": name }),
            );
        }
        let downloads =
            downloads::folder(app, false).ok_or_else(|| io::Error::other("no downloads"))?;
        let path = downloads::free_name(&downloads, Path::new(&name), Path::exists);
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&path)?;
        let made = told(&json!({ "asks": "backup", "app": ours, "to": file.as_raw_fd() }));
        if made.is_err() {
            let _ = fs::remove_file(&path);
        }
        made
    });
    let _ = fs::remove_dir_all(&pack);
    done.map(drop)
}

fn pack_into(folder: &Path, pack: &Path) -> io::Result<()> {
    empty(pack)?;
    for name in OURS {
        copy(&folder.join(name), &pack.join(name))?;
    }
    Ok(())
}

/// A file or a folder with all in it. What is not there is no error, and a link is nothing the app keeps.
fn copy(from: &Path, to: &Path) -> io::Result<()> {
    let Ok(what) = from.symlink_metadata() else {
        return Ok(());
    };
    if what.is_file() {
        fs::copy(from, to)?;
    } else if what.is_dir() {
        fs::create_dir_all(to)?;
        for entry in fs::read_dir(from)? {
            let name = entry?.file_name();
            copy(&from.join(&name), &to.join(&name))?;
        }
    }
    Ok(())
}

/// A file or a folder with all in it, or nothing.
fn delete(path: &Path) -> io::Result<()> {
    let Ok(what) = path.symlink_metadata() else {
        return Ok(());
    };
    if what.is_dir() {
        fs::remove_dir_all(path)
    } else {
        fs::remove_file(path)
    }
}

fn empty(folder: &Path) -> io::Result<()> {
    let _ = fs::remove_dir_all(folder);
    fs::create_dir_all(folder)
}

fn restore(app: &AppHandle, path: &Path) -> io::Result<()> {
    let folder = folder(app)?;
    let new = folder.join("brought.new");
    empty(&new)?;
    let (file, ours) = (File::open(path)?, File::open(&new)?);
    let asked = json!({ "asks": "restore", "app": ours.as_raw_fd(), "from": file.as_raw_fd() });
    if let Err(error) = told::<Value>(&asked) {
        let _ = fs::remove_dir_all(&new);
        return Err(error);
    }
    let _ = fs::remove_dir_all(folder.join(BEFORE));
    let _ = fs::remove_dir_all(folder.join(BROUGHT));
    fs::rename(&new, folder.join(BROUGHT))?;
    begin_again(app);
    Ok(())
}

fn undo(app: &AppHandle) -> io::Result<()> {
    let folder = folder(app)?;
    told::<Value>(&json!({ "asks": "undo" }))?;
    if folder.join(BEFORE).exists() {
        let _ = fs::remove_dir_all(folder.join(BROUGHT));
        fs::rename(folder.join(BEFORE), folder.join(BROUGHT))?;
    }
    begin_again(app);
    Ok(())
}

fn remove(app: &AppHandle) -> io::Result<()> {
    let folder = folder(app)?;
    told::<Value>(&json!({ "asks": "forget" }))?;
    empty(&folder.join(BROUGHT))?;
    File::create(folder.join(BROUGHT).join(FORGET))?;
    begin_again(app);
    Ok(())
}

/// The session starts the app again as soon as it has ended, and the browser with it.
fn begin_again(app: &AppHandle) {
    crate::launch::exiting(crate::launch::ExitCause::Restart);
    before_update(app, true);
    app.exit(0);
}

/// As the app starts, before it reads what it keeps in `folder`: what came back takes its place, and what is there now is
/// kept as what was before. Cut off anywhere, the next start goes on from there.
pub fn settle(folder: &Path) {
    let (brought, before) = (folder.join(BROUGHT), folder.join(BEFORE));
    if !brought.is_dir() {
        let since = before.metadata().and_then(|kept| kept.modified());
        if since.is_ok_and(|since| since.elapsed().is_ok_and(|age| age > BEFORE_FOR)) {
            let _ = fs::remove_dir_all(before);
        }
        return;
    }
    let done = || -> io::Result<()> {
        if brought.join(FORGET).exists() {
            for name in OURS.iter().chain(&THIS_PCS) {
                delete(&folder.join(name))?;
            }
            delete(&before)?;
            return fs::remove_dir_all(&brought);
        }
        fs::create_dir_all(&before)?;
        for name in OURS {
            let (now, was, new) = (folder.join(name), before.join(name), brought.join(name));
            if now.exists() && !was.exists() {
                fs::rename(&now, &was)?;
            }
            if new.exists() {
                fs::rename(&new, &now)?;
            }
        }
        fs::remove_dir_all(&brought)
    };
    if let Err(error) = done() {
        eprintln!("intentic: what the browser kept did not come back whole: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(name: &str) -> PathBuf {
        let folder = std::env::temp_dir().join(format!("{name}-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&folder).unwrap();
        folder
    }

    fn read(path: PathBuf) -> Option<String> {
        fs::read_to_string(path).ok()
    }

    #[test]
    fn a_backup_says_whose_it_is_and_nothing_else_is_taken_for_one() {
        let text = format!(
            "{FIRST}{{\"from\":\"ThinkPad X1\",\"at\":5,\"system\":\"1\",\"salt\":\"\"}}\nrest"
        );
        let said = Label {
            from: "ThinkPad X1".to_string(),
            at: 5,
        };
        assert_eq!(label(text.as_bytes()), Some(said));
        for other in ["", "intentic-browser 1", "intentic-browser 2\n{}\n", FIRST] {
            assert_eq!(label(other.as_bytes()), None);
        }
        let folder = at("backups");
        for name in ["a.intentic-browser", "a.zip"] {
            fs::write(folder.join(name), &text).unwrap();
        }
        fs::write(folder.join("b.intentic-browser"), "no").unwrap();
        let found = among(&folder, Some("STICK"));
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].drive.as_deref(), Some("STICK"));
        assert_eq!(found[0].path, folder.join("a.intentic-browser"));
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn it_is_named_by_the_moment_and_by_nothing_that_leads_elsewhere() {
        assert_eq!(
            called("2026-12-29 14.05").unwrap(),
            "Browser 2026-12-29 14.05.intentic-browser"
        );
        for other in ["", "../../a", "a", "2026-12-29 14:05", &"1".repeat(21)] {
            assert!(called(other).is_err(), "{other}");
        }
    }

    #[test]
    fn what_came_back_takes_the_place_of_what_was_and_goes_back_the_same_way() {
        let folder = at("settle");
        fs::write(folder.join("history.json"), "old").unwrap();
        fs::write(folder.join("looks.json"), "old").unwrap();
        fs::write(folder.join("agents.json"), "here").unwrap();
        fs::create_dir_all(folder.join("brought/reading")).unwrap();
        fs::write(folder.join("brought/history.json"), "new").unwrap();
        fs::write(folder.join("brought/reading/a"), "new").unwrap();
        settle(&folder);
        assert_eq!(read(folder.join("history.json")).as_deref(), Some("new"));
        assert_eq!(read(folder.join("reading/a")).as_deref(), Some("new"));
        assert_eq!(read(folder.join("looks.json")), None);
        assert_eq!(read(folder.join("agents.json")).as_deref(), Some("here"));
        assert!(!folder.join(BROUGHT).exists());
        // A start with nothing new changes nothing.
        settle(&folder);
        fs::rename(folder.join(BEFORE), folder.join(BROUGHT)).unwrap();
        settle(&folder);
        assert_eq!(read(folder.join("history.json")).as_deref(), Some("old"));
        assert_eq!(read(folder.join("looks.json")).as_deref(), Some("old"));
        assert_eq!(
            read(folder.join("before/reading/a")).as_deref(),
            Some("new")
        );
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_start_that_was_cut_off_goes_on() {
        let folder = at("cut");
        for (name, is) in [("before/history.json", "old"), ("history.json", "new")] {
            fs::create_dir_all(folder.join(name).parent().unwrap()).unwrap();
            fs::write(folder.join(name), is).unwrap();
        }
        fs::create_dir_all(folder.join(BROUGHT)).unwrap();
        settle(&folder);
        assert_eq!(read(folder.join("history.json")).as_deref(), Some("new"));
        assert_eq!(
            read(folder.join("before/history.json")).as_deref(),
            Some("old")
        );
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn nothing_is_left_of_what_is_forgotten() {
        let folder = at("forget");
        // Among it what a restore left from before.
        for name in ["before", "reading"] {
            fs::create_dir_all(folder.join(name)).unwrap();
        }
        for name in [
            "history.json",
            "activity.json",
            "sandboxes.json",
            "before/history.json",
            "reading/a",
        ] {
            fs::write(folder.join(name), "it").unwrap();
        }
        fs::create_dir_all(folder.join(BROUGHT)).unwrap();
        fs::write(folder.join(BROUGHT).join(FORGET), "").unwrap();
        settle(&folder);
        let left: Vec<_> = fs::read_dir(&folder).unwrap().flatten().collect();
        assert_eq!(left.len(), 1, "{left:?}");
        assert_eq!(left[0].file_name(), "sandboxes.json");
        fs::remove_dir_all(folder).unwrap();
    }
}
