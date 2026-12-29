//! WHAT THE BROWSER KEEPS, PUT AWAY AND BROUGHT BACK on Intentic OS (2026-12-29): a backup, the same browser on a second PC,
//! and the move to it. The sign-ins are in an account that no program of the person's can read (container.rs), so it is the
//! system that makes the file and takes one in (`_hosts/os/base/vault/vault.blood`), sealed with this PC's recovery key.
//! The app adds what it keeps of the browser itself ([`OURS`]), and says where the file goes and which one comes back.
//!
//! So what the browser has is in two halves, and they change together. Each state of the two has a name, and the system says
//! which one it is (places.blood). The app asks as it starts and brings its own half there ([`settle`]): from what came back
//! ([`BROUGHT`]), or from what was before ([`BEFORE`]), which stays for a week. What takes room on the disk is done before
//! anything changes places ([`COMING`]), and from there on the state is [`BETWEEN`]: one that was cut off is gone on with, or
//! back from.

use super::super::{before_update, downloads, save, Browser};
use super::container;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufRead, ErrorKind, Read, Write};
use std::os::fd::AsRawFd;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, TryLockError};
use std::time::Duration;
use tauri::{AppHandle, Manager};

const EXTENSION: &str = "intentic-browser";
/// What one among the downloads has after its name until it is whole.
const UNFINISHED: &str = ".intentic-browser.part";

/// How such a file begins (sealed.blood), and more than its label is long.
const FIRST: &str = "intentic-browser 1\n";
const LABEL_ROOM: u64 = 4096;
/// More than a PC's name is long.
const NAME_ROOM: usize = 60;

/// What the app keeps of the browser, in its folder: this goes along. A name without an extension is a folder's.
const OURS: [&str; 14] = [
    "accounts.json",
    "blocker.json",
    "extensions",
    "folds.json",
    "hidden.json",
    "history.json",
    "icons.json",
    "looks.json",
    "permissions.json",
    "reading",
    "scripts",
    "session.json",
    "small.json",
    "translate.json",
];
/// What stays where nothing of the browser is to stay: this PC's sandboxes, the languages it can translate, and what says that
/// the sign-ins of an older engine came along already (moved.rs). Everything else goes, whatever it is.
const STAYS: [&str; 4] = [
    "sandboxes.json",
    "translate",
    "engine-moved-web",
    "engine-moved-workspace",
];

/// Holds the name of the state this half is in; that of a PC where nothing ever came back is not written down.
const STATE: &str = "state";
const FIRST_STATE: &str = "first";
/// How the name of one begins that nothing is in. What is kept of it once it is left has the rest of the name.
const EMPTY_STATE: &str = "none-";
/// What it holds while some of what is here is of one state and some of another.
const BETWEEN: &str = "between";
/// The folder of a state that came back, and of one that was: these and its name.
const BROUGHT: &str = "brought-";
const BEFORE: &str = "before-";
/// And of the one that takes the place of what is here: all of it at first, and less with each that did.
const COMING: &str = "coming-";
/// After the name of one of [`OURS`] in there that this state has not.
const NONE: &str = ".none";
/// What goes into a backup, while one is made.
const PACK: &str = "pack-";

/// How long the system may take to say which state it is. The browser of before may be ending still.
const SETTLES_WITHIN: Duration = Duration::from_secs(20);

/// One at a time: the next one clears away what one before it left among the downloads.
static MAKING: Mutex<()> = Mutex::new(());
/// This half is in the state the system is in. Where it is not, the next start makes it so, and a backup of the two would be of
/// neither.
static FOLLOWS: AtomicBool = AtomicBool::new(false);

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

/// The state that is, whether nothing is in it, and the one before, or no name.
#[derive(Debug, Default, Deserialize)]
struct Settled {
    is: String,
    empty: bool,
    before: String,
    /// Something that came back may not be whole yet, and has no state.
    doing: bool,
}

/// The system said no, and why. Any other error leaves open what it did.
#[derive(Debug)]
struct No(String);

impl std::fmt::Display for No {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for No {}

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
    told_within(asked, None)
}

fn told_within<T: DeserializeOwned>(asked: &Value, within: Option<Duration>) -> io::Result<T> {
    let mut line = String::new();
    let mut system = container::ask(asked)?;
    system.get_ref().set_read_timeout(within)?;
    system.read_line(&mut line)?;
    let said: Value = serde_json::from_str(&line)?;
    if let Some(why) = said.get("no").and_then(Value::as_str) {
        return Err(io::Error::other(No(why.to_string())));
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
            // Anybody may have written that. It is only true once the file is open.
            let from = from.chars().filter(|sign| !sign.is_control());
            let from = from.take(NAME_ROOM).collect();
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
    let _making = match MAKING.try_lock() {
        Err(TryLockError::WouldBlock) => return Err(io::Error::other("busy")),
        making => making,
    };
    let folder = folder(app)?;
    if !FOLLOWS.load(Ordering::SeqCst) || !save(app, true) {
        return Err(io::Error::other("the app's part is not all there"));
    }
    let pack = folder.join(format!("{PACK}{}", uuid::Uuid::new_v4().simple()));
    let done = pack_into(&folder, &pack).and_then(|()| {
        let ours = File::open(&pack)?;
        let ours = ours.as_raw_fd();
        if let Some(drive) = drive {
            return told::<Value>(
                &json!({ "asks": "backup", "app": ours, "drive": drive, "name": name }),
            )
            .map(drop);
        }
        let downloads =
            downloads::folder(app, false).ok_or_else(|| io::Error::other("no downloads"))?;
        make_in(&downloads, &name, |file| {
            told::<Value>(&json!({ "asks": "backup", "app": ours, "to": file.as_raw_fd() }))
                .map(drop)
        })?;
        // Only now is it one that can be found.
        told::<Value>(&json!({ "asks": "made" })).map(drop)
    });
    delete(&pack)?;
    done
}

/// The file `name` in `folder`, which has that name once `make` has made it whole.
fn make_in(
    folder: &Path,
    name: &str,
    make: impl FnOnce(&File) -> io::Result<()>,
) -> io::Result<()> {
    // What one leaves behind that was cut off, by the PC losing its power for one.
    for entry in fs::read_dir(folder)?.flatten() {
        let is_left = |name: &str| name.starts_with("Browser ") && name.ends_with(UNFINISHED);
        if entry.file_name().to_str().is_some_and(is_left) {
            let _ = fs::remove_file(entry.path());
        }
    }
    let unfinished = folder.join(format!("{name}.part"));
    let file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&unfinished)?;
    let made = make(&file).and_then(|()| {
        // By a second name and not by another: that never takes the place of a file that is there.
        fs::hard_link(
            &unfinished,
            downloads::free_name(folder, Path::new(name), Path::exists),
        )
    });
    fs::remove_file(&unfinished)?;
    made?;
    sync(folder)
}

fn pack_into(folder: &Path, pack: &Path) -> io::Result<()> {
    delete(pack)?;
    fs::create_dir(pack)?;
    OURS.iter()
        .try_for_each(|name| copy(&folder.join(name), &pack.join(name)))
}

/// Nothing there is no error: much of it a browser only has once it was used for something.
fn there<T>(done: io::Result<T>) -> io::Result<Option<T>> {
    match done {
        Ok(is) => Ok(Some(is)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

/// A file or a folder with all in it, or nothing where nothing is. A link is nothing the app keeps.
fn copy(from: &Path, to: &Path) -> io::Result<()> {
    let Some(what) = there(from.symlink_metadata())? else {
        return Ok(());
    };
    if what.is_file() {
        there(fs::copy(from, to))?;
    } else if what.is_dir() {
        fs::create_dir_all(to)?;
        for entry in there(fs::read_dir(from))?.into_iter().flatten() {
            let name = entry?.file_name();
            copy(&from.join(&name), &to.join(&name))?;
        }
    }
    Ok(())
}

/// A file or a folder with all in it, or nothing.
fn delete(path: &Path) -> io::Result<()> {
    let Some(what) = there(path.symlink_metadata())? else {
        return Ok(());
    };
    let gone = if what.is_dir() {
        fs::remove_dir_all(path)
    } else {
        fs::remove_file(path)
    };
    there(gone).map(drop)
}

/// Everything written on the disk `folder` is on is there after a power cut too.
fn sync(folder: &Path) -> io::Result<()> {
    let folder = File::open(folder)?;
    // SAFETY: a call with one number, of a folder that is open for as long as it takes.
    if unsafe { libc::syncfs(folder.as_raw_fd()) } < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

fn restore(app: &AppHandle, path: &Path) -> io::Result<()> {
    // Among those of the system no two states have one name, and this one never comes a second time.
    let state = uuid::Uuid::new_v4().simple().to_string();
    let brought = folder(app)?.join(format!("{BROUGHT}{state}"));
    let file = File::open(path)?;
    fs::create_dir(&brought)?;
    let ours = File::open(&brought)?;
    let asked = json!({ "asks": "restore", "app": ours.as_raw_fd(), "from": file.as_raw_fd(), "state": state });
    if let Err(error) = told::<Value>(&asked) {
        // One that did not say so may have it come next all the same.
        if error.get_ref().is_some_and(|why| why.is::<No>()) {
            let _ = delete(&brought);
        }
        return Err(error);
    }
    begin_again(app);
    Ok(())
}

fn undo(app: &AppHandle) -> io::Result<()> {
    told::<Value>(&json!({ "asks": "undo" }))?;
    begin_again(app);
    Ok(())
}

fn remove(app: &AppHandle) -> io::Result<()> {
    told::<Value>(&json!({ "asks": "forget" }))?;
    begin_again(app);
    Ok(())
}

/// The session starts the app again as soon as it has ended, and the browser with it.
fn begin_again(app: &AppHandle) {
    crate::launch::exiting(crate::launch::ExitCause::Restart);
    before_update(app, true);
    app.exit(0);
}

/// As the app starts, before it reads what it keeps in `folder`: that is the half of what the browser has from now on. Where
/// the system does not say what that is, both stay as they are.
pub fn settle(folder: &Path) {
    if !container::is_wanted() {
        return;
    }
    let done = told_within(&json!({ "asks": "settle" }), Some(SETTLES_WITHIN))
        .and_then(|system| follow(folder, &system));
    FOLLOWS.store(done.is_ok(), Ordering::SeqCst);
    if let Err(error) = done {
        eprintln!(
            "intentic: what the app keeps of the browser did not follow the system's part: {error}"
        );
    }
}

fn follow(folder: &Path, system: &Settled) -> io::Result<()> {
    let own = own_state(folder)?;
    if own != system.is {
        let coming = folder.join(format!("{COMING}{}", system.is));
        if own != BETWEEN || !is_there(&coming)? {
            // One that was here since is newer than what it came as.
            let [was, came] =
                [BEFORE, BROUGHT].map(|kind| folder.join(format!("{kind}{}", system.is)));
            let from = match (is_there(&was)?, is_there(&came)?) {
                (true, _) => Some(was),
                (false, true) => Some(came),
                // On a PC whose home began anew: what is here by now is this state's.
                (false, false) => None,
            };
            if let Some(from) = from {
                if own.strip_prefix(EMPTY_STATE).unwrap_or(&own) == system.before {
                    keep(folder, &system.before)?;
                }
                make_ready(folder, &from, &coming)?;
                write_state(folder, BETWEEN)?;
            } else if system.empty {
                for entry in fs::read_dir(folder)? {
                    let entry = entry?;
                    if !STAYS.iter().any(|name| entry.file_name() == *name) {
                        delete(&entry.path())?;
                    }
                }
            }
        }
        if is_there(&coming)? {
            for name in OURS {
                take(&coming, folder, name)?;
            }
        }
        sync(folder)?;
        write_state(folder, &system.is)?;
    }
    tidy(folder, system)
}

fn own_state(folder: &Path) -> io::Result<String> {
    let own = there(fs::read_to_string(folder.join(STATE)))?;
    Ok(own.unwrap_or_else(|| FIRST_STATE.to_string()))
}

/// Not for certain is an error: what is not there is taken for deleted.
fn is_there(path: &Path) -> io::Result<bool> {
    Ok(there(path.symlink_metadata())?.is_some())
}

/// What is here now is what was before, whole. One of that name is of a start that did not come this far, and older.
fn keep(folder: &Path, state: &str) -> io::Result<()> {
    let kept = folder.join(format!("{BEFORE}{state}"));
    let unfinished = kept.with_extension("new");
    pack_into(folder, &unfinished)?;
    sync(folder)?;
    delete(&kept)?;
    fs::rename(unfinished, kept)
}

/// `coming` is all that `from` has, and says of the rest that it has none. What is no file there where one belongs, or no
/// folder, is none. Of another state that was on its way nothing is left.
fn make_ready(folder: &Path, from: &Path, coming: &Path) -> io::Result<()> {
    for entry in fs::read_dir(folder)? {
        let entry = entry?;
        if entry.file_name().to_string_lossy().starts_with(COMING) {
            delete(&entry.path())?;
        }
    }
    let unfinished = coming.with_extension("new");
    fs::create_dir(&unfinished)?;
    for name in OURS {
        let (its, new) = (from.join(name), unfinished.join(name));
        let what = there(its.symlink_metadata())?;
        let is_right = what.is_some_and(|what| match Path::new(name).extension() {
            Some(_) => what.is_file(),
            None => what.is_dir(),
        });
        if is_right {
            copy(&its, &new)?;
        } else {
            File::create(unfinished.join(format!("{name}{NONE}")))?;
        }
    }
    sync(folder)?;
    fs::rename(unfinished, coming)?;
    sync(folder)
}

/// `name` is as `coming` has it, which has it no more then.
fn take(coming: &Path, folder: &Path, name: &str) -> io::Result<()> {
    let (new, none) = (coming.join(name), coming.join(format!("{name}{NONE}")));
    if is_there(&new)? {
        delete(&folder.join(name))?;
        fs::rename(new, folder.join(name))?;
    } else if is_there(&none)? {
        delete(&folder.join(name))?;
        delete(&none)?;
    }
    Ok(())
}

fn write_state(folder: &Path, state: &str) -> io::Result<()> {
    let next = folder.join("state.next");
    let mut file = File::create(&next)?;
    file.write_all(state.as_bytes())?;
    file.sync_all()?;
    fs::rename(next, folder.join(STATE))?;
    sync(folder)
}

/// Only the one it can go back to is kept, and what a start or an answer left that was cut off goes.
fn tidy(folder: &Path, system: &Settled) -> io::Result<()> {
    for entry in fs::read_dir(folder)? {
        let entry = entry?;
        let name = entry.file_name();
        let name = name.to_string_lossy();
        let is_over = if let Some(state) = name.strip_prefix(BEFORE) {
            state != system.before
        } else if let Some(state) = name.strip_prefix(BROUGHT) {
            // The system may be putting something into one that has no state yet.
            state == system.is || state != system.before && !system.doing
        } else {
            name.starts_with(COMING) || name.starts_with(PACK) && !system.doing
        };
        if is_over {
            delete(&entry.path())?;
        }
    }
    Ok(())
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

    /// The names in `folder`, but for that of the state.
    fn names(folder: &Path) -> Vec<String> {
        let all = fs::read_dir(folder).unwrap().flatten();
        let mut names: Vec<String> = all
            .map(|entry| entry.file_name().into_string().unwrap())
            .filter(|name| name != STATE)
            .collect();
        names.sort();
        names
    }

    fn put(folder: &Path, files: &[(&str, &str)]) {
        for (name, is) in files {
            let path = folder.join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, is).unwrap();
        }
    }

    fn system(is: &str, before: &str) -> Settled {
        Settled {
            is: is.to_string(),
            before: before.to_string(),
            ..Settled::default()
        }
    }

    /// Everything the browser reads as it starts is of one of the three kinds, and a new file has to be given one.
    #[test]
    fn it_is_known_of_every_file_whether_it_goes_along() {
        const THIS_PCS: [&str; 4] = [
            "activity.json",
            "agents.json",
            "downloads.json",
            // The older engine's, whose sign-ins the system has by now.
            "profile",
        ];
        let load = include_str!("../../browser.rs");
        let load = &load[load.find("pub fn load(").unwrap()..];
        let load = &load[..load.find("fn hosts(").unwrap()];
        let read: Vec<&str> = load
            .split("folder.join(\"")
            .skip(1)
            .filter_map(|rest| rest.split('"').next())
            .collect();
        assert!(read.len() > 10, "{read:?}");
        for name in read {
            let kinds = [&OURS[..], &STAYS[..], &THIS_PCS[..]];
            let its = kinds.iter().filter(|kind| kind.contains(&name)).count();
            assert_eq!(its, 1, "{name}");
        }
    }

    #[test]
    fn what_came_back_takes_the_place_of_what_was_and_goes_back_the_same_way() {
        let folder = at("settle");
        put(
            &folder,
            &[
                ("history.json", "old"),
                ("looks.json", "old"),
                ("agents.json", "here"),
                ("brought-b/history.json", "new"),
                ("brought-b/reading/a", "new"),
            ],
        );
        // Nothing changes until the system says so.
        follow(
            &folder,
            &Settled {
                doing: true,
                ..system("first", "")
            },
        )
        .unwrap();
        assert_eq!(read(folder.join("history.json")).as_deref(), Some("old"));
        follow(&folder, &system("b", "first")).unwrap();
        assert_eq!(read(folder.join("history.json")).as_deref(), Some("new"));
        assert_eq!(
            names(&folder),
            ["agents.json", "before-first", "history.json", "reading"]
        );
        // The next start changes nothing, and one after a day of use takes that along when it goes back.
        put(&folder, &[("history.json", "newer")]);
        follow(&folder, &system("b", "first")).unwrap();
        assert_eq!(read(folder.join("history.json")).as_deref(), Some("newer"));
        follow(&folder, &system("first", "b")).unwrap();
        assert_eq!(read(folder.join("history.json")).as_deref(), Some("old"));
        assert_eq!(read(folder.join("looks.json")).as_deref(), Some("old"));
        assert_eq!(
            read(folder.join("before-b/history.json")).as_deref(),
            Some("newer")
        );
        // And once its week is over.
        follow(&folder, &system("first", "")).unwrap();
        assert_eq!(
            names(&folder),
            ["agents.json", "history.json", "looks.json"]
        );
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_start_that_was_cut_off_anywhere_is_done_again() {
        let folder = at("cut");
        put(
            &folder,
            &[
                ("state", BETWEEN),
                ("before-first/history.json", "old"),
                ("before-first/looks.json", "old"),
                // This far it came.
                ("history.json", "new"),
                ("icons.json", "old"),
                ("looks.json", "old"),
                ("coming-b/icons.json", "new"),
                ("coming-b/looks.json.none", ""),
                ("brought-b/history.json", "new"),
                ("brought-b/icons.json", "new"),
            ],
        );
        follow(&folder, &system("b", "first")).unwrap();
        assert_eq!(read(folder.join("history.json")).as_deref(), Some("new"));
        assert_eq!(read(folder.join("icons.json")).as_deref(), Some("new"));
        assert_eq!(
            read(folder.join("before-first/history.json")).as_deref(),
            Some("old")
        );
        assert_eq!(
            names(&folder),
            ["before-first", "history.json", "icons.json"]
        );
        fs::remove_dir_all(folder).unwrap();
    }

    /// The disk was full, or a file could not be read, and the app went on with some of each. Back from there is all of what was,
    /// and forward again all of what came.
    #[test]
    fn an_undo_from_halfway_brings_back_all_of_it() {
        let folder = at("halfway");
        put(
            &folder,
            &[
                ("history.json", "old"),
                ("looks.json", "old"),
                ("reading/a", "old"),
                ("brought-b/history.json", "new"),
                ("brought-b/looks.json", "new"),
            ],
        );
        let coming = folder.join("coming-b");
        keep(&folder, "first").unwrap();
        make_ready(&folder, &folder.join("brought-b"), &coming).unwrap();
        write_state(&folder, BETWEEN).unwrap();
        take(&coming, &folder, "history.json").unwrap();
        take(&coming, &folder, "reading").unwrap();
        assert_eq!(read(folder.join("history.json")).as_deref(), Some("new"));
        assert_eq!(read(folder.join("reading/a")), None);
        follow(&folder, &system("first", "b")).unwrap();
        for name in ["history.json", "looks.json", "reading/a"] {
            assert_eq!(read(folder.join(name)).as_deref(), Some("old"), "{name}");
        }
        assert_eq!(
            names(&folder),
            ["brought-b", "history.json", "looks.json", "reading"]
        );
        follow(&folder, &system("b", "first")).unwrap();
        for name in ["history.json", "looks.json"] {
            assert_eq!(read(folder.join(name)).as_deref(), Some("new"), "{name}");
        }
        assert_eq!(
            read(folder.join("before-first/reading/a")).as_deref(),
            Some("old")
        );
        fs::remove_dir_all(folder).unwrap();
    }

    /// Nothing has changed places yet where there is no room for it, and what was done since is not lost.
    #[test]
    fn a_start_that_could_not_get_ready_leaves_all_as_it_is() {
        let folder = at("unready");
        put(
            &folder,
            &[
                ("history.json", "old"),
                ("brought-b/history.json", "new"),
                ("before-first.new/a", ""),
            ],
        );
        fs::create_dir_all(folder.join("coming-b.new/left")).unwrap();
        keep(&folder, "first").unwrap();
        put(&folder, &[("history.json", "newer")]);
        follow(&folder, &system("b", "first")).unwrap();
        assert_eq!(read(folder.join("history.json")).as_deref(), Some("new"));
        assert_eq!(
            read(folder.join("before-first/history.json")).as_deref(),
            Some("newer")
        );
        assert_eq!(names(&folder), ["before-first", "history.json"]);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn what_was_done_with_it_since_it_came_counts() {
        let folder = at("newer");
        put(
            &folder,
            &[
                ("state", "first"),
                ("history.json", "old"),
                ("before-b/history.json", "newer"),
                ("brought-b/history.json", "new"),
            ],
        );
        follow(&folder, &system("b", "first")).unwrap();
        assert_eq!(read(folder.join("history.json")).as_deref(), Some("newer"));
        assert_eq!(names(&folder), ["before-first", "history.json"]);
        fs::remove_dir_all(folder).unwrap();
    }

    /// The system went on twice while the app could not: what is before is of a state this half was never in.
    #[test]
    fn it_follows_from_a_state_the_system_left_long_ago() {
        let folder = at("missed");
        put(
            &folder,
            &[
                ("history.json", "first"),
                ("brought-b/history.json", "b"),
                ("brought-c/history.json", "c"),
            ],
        );
        follow(&folder, &system("c", "b")).unwrap();
        assert_eq!(names(&folder), ["brought-b", "history.json"]);
        assert_eq!(read(folder.join("history.json")).as_deref(), Some("c"));
        follow(&folder, &system("b", "c")).unwrap();
        assert_eq!(read(folder.join("history.json")).as_deref(), Some("b"));
        assert_eq!(names(&folder), ["before-c", "history.json"]);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn only_what_should_be_a_file_or_a_folder_there_comes_in() {
        let folder = at("odd");
        put(
            &folder,
            &[
                ("looks.json", "old"),
                ("brought-b/history.json/a", "x"),
                ("brought-b/reading", "x"),
                ("brought-b/sandboxes.json", "theirs"),
                ("brought-b/accounts.json", "new"),
                ("sandboxes.json", "mine"),
            ],
        );
        std::os::unix::fs::symlink("/etc/passwd", folder.join("brought-b/icons.json")).unwrap();
        follow(&folder, &system("b", "")).unwrap();
        assert_eq!(names(&folder), ["accounts.json", "sandboxes.json"]);
        assert_eq!(read(folder.join("sandboxes.json")).as_deref(), Some("mine"));
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn one_that_is_coming_in_is_left_alone() {
        let folder = at("coming");
        put(
            &folder,
            &[
                ("brought-b/history.json", "ne"),
                ("brought-first/history.json", "it"),
                ("pack-1/a", ""),
            ],
        );
        let mut system = system("first", "");
        system.doing = true;
        follow(&folder, &system).unwrap();
        assert_eq!(names(&folder), ["brought-b", "pack-1"]);
        system.doing = false;
        follow(&folder, &system).unwrap();
        assert!(names(&folder).is_empty());
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn nothing_is_left_of_what_is_forgotten_but_what_is_not_the_browsers() {
        let folder = at("forget");
        put(
            &folder,
            &[
                ("history.json", "it"),
                ("history.json.next", "it"),
                ("activity.json", "it"),
                ("sandboxes.json", "it"),
                ("before-b/history.json", "it"),
                ("reading/a", "it"),
                ("profile/cookies", "it"),
                ("profile-2/cookies", "it"),
                ("engine-profile/web/Cookies", "it"),
                ("something-new", "it"),
                ("translate/en-de/model", "it"),
            ],
        );
        let system = Settled {
            empty: true,
            ..system("none-1", "")
        };
        follow(&folder, &system).unwrap();
        assert_eq!(names(&folder), ["sandboxes.json", "translate"]);
        // What is there by then is kept like any other's, and comes back.
        put(&folder, &[("history.json", "again")]);
        follow(&folder, &system).unwrap();
        assert_eq!(read(folder.join("history.json")).as_deref(), Some("again"));
        put(&folder, &[("brought-b/history.json", "new")]);
        follow(&folder, &self::system("b", "1")).unwrap();
        assert_eq!(read(folder.join("history.json")).as_deref(), Some("new"));
        follow(&folder, &self::system("1", "b")).unwrap();
        assert_eq!(read(folder.join("history.json")).as_deref(), Some("again"));
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_backup_among_the_downloads_has_its_name_once_it_is_whole() {
        let folder = at("downloads");
        let name = "Browser 1.intentic-browser";
        put(
            &folder,
            &[
                (name, "one"),
                ("Browser 0.intentic-browser.part", "cut off"),
                ("mine.part", "mine"),
            ],
        );
        let failed = make_in(&folder, name, |mut file| {
            file.write_all(b"half")?;
            Err(io::Error::other("full"))
        });
        assert_eq!(failed.unwrap_err().to_string(), "full");
        assert_eq!(names(&folder), [name, "mine.part"]);
        make_in(&folder, name, |mut file| file.write_all(b"two")).unwrap();
        assert_eq!(read(folder.join(name)).as_deref(), Some("one"));
        assert_eq!(
            read(folder.join("Browser 1 (1).intentic-browser")).as_deref(),
            Some("two")
        );
        assert_eq!(names(&folder).len(), 3);
        fs::remove_dir_all(folder).unwrap();
    }
}
