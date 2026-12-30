//! WHAT THE BROWSER KEEPS, PUT AWAY AND BROUGHT BACK on Intentic OS (2026-12-29): a backup, the same browser on a second PC,
//! and the move to it. The sign-ins are in an account that no program of the person's can read (container.rs), so it is the
//! system that makes the file and takes one in (`_hosts/os/base/vault/vault.blood`), sealed with this PC's recovery key.
//! The app adds what it keeps of the browser itself ([`OURS`]), and says where the file goes and which one comes back.
//!
//! So what the browser has is in two halves, and they have to be of one state. Each state has a name and a folder here of its
//! own ([`place`]): what comes back is put into a new one, and what was before stays in its own for a week. None is ever made
//! into another. The system alone says which is the browser's (places.blood). The app asks as it starts ([`settle`]), reads and
//! writes in that one until it ends, and says its name whenever it wants the browser started or a backup made, which the system
//! does in that state and in no other. Where it cannot say, the browser does not start, and nothing of any state is touched.

use super::super::{before_update, downloads, save, Browser};
use super::container;
use crate::handed_setup::HandedSetups;
use crate::onboarding::PREFETCH_RUNS;
use crate::windows::{quit::quit_now, unsaved::unsaved_windows};
use crate::{project, scripts};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufRead, ErrorKind, Read};
use std::os::fd::AsRawFd;
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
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

/// The state a PC begins in. What the app keeps of that one is in the browser's folder itself.
const FIRST_STATE: &str = "first";
/// And that of any other in a folder there, by its name.
const AT: &str = "at-";
/// How the name of one begins that nothing was in when it began. Its folder has the rest of the name.
const EMPTY_STATE: &str = "none-";
/// Everything is in this folder of the session's while the state is not known. Nobody reads it later.
const NOWHERE: &str = "intentic-browser-nowhere";
/// What goes into a backup, while one is made.
const PACK: &str = "pack-";

/// How long the system may take to say which state it is. The browser of before may be ending still.
const SETTLES_WITHIN: Duration = Duration::from_secs(20);

/// And how long once the app is up without that.
const SAYS_WITHIN: Duration = Duration::from_secs(120);

/// How long until it is asked again, at first.
const AGAIN: Duration = Duration::from_secs(5);

/// One at a time: the next one clears away what one before it left among the downloads.
static MAKING: Mutex<()> = Mutex::new(());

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

/// The state that is, whether nothing was in it when it began, and the one before, or no name.
#[derive(Debug, Default, Deserialize)]
struct Settled {
    is: String,
    empty: bool,
    before: String,
    /// One that has no name there yet may still get it.
    doing: bool,
}

/// When a backup was made, as its label has it.
#[derive(Debug, Deserialize)]
struct Made {
    at: u64,
}

/// It was not done, and why: the system said so, or could not be asked. Any other error leaves open what it did.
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
/// `unsaved`, `working`, or anything else.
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
    let mut system =
        container::ask(asked).map_err(|error| io::Error::other(No(error.to_string())))?;
    system.get_ref().set_read_timeout(within)?;
    system.read_line(&mut line)?;
    let said: Value = serde_json::from_str(&line)?;
    if let Some(why) = said.get("no").and_then(Value::as_str) {
        return Err(io::Error::other(No(why.to_string())));
    }
    Ok(serde_json::from_value(said)?)
}

/// The state that is, for whatever is to be done with it.
fn state(app: &AppHandle) -> io::Result<String> {
    let state = app.state::<Browser>().engine.state.clone();
    state.ok_or_else(|| io::Error::other("the system has not said which it is"))
}

/// All that is kept in it is on its way to the disk.
fn saved(app: &AppHandle) -> io::Result<()> {
    if save(app, true) {
        return Ok(());
    }
    Err(io::Error::other("the app's part is not all there"))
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
    let state = state(app)?;
    saved(app)?;
    let browser = app.state::<Browser>();
    let pack = format!("{PACK}{}", uuid::Uuid::new_v4().simple());
    let pack = browser.folder.join(pack);
    let done = pack_into(&browser.kept, &pack).and_then(|()| {
        let ours = File::open(&pack)?;
        let ours = ours.as_raw_fd();
        if let Some(drive) = drive {
            let asked = json!({ "asks": "backup", "state": state, "app": ours, "drive": drive, "name": name });
            return told::<Value>(&asked).map(drop);
        }
        let downloads =
            downloads::folder(app, false).ok_or_else(|| io::Error::other("no downloads"))?;
        let made: Made = make_in(&downloads, &name, |file| {
            let to = file.as_raw_fd();
            told(&json!({ "asks": "backup", "state": state, "app": ours, "to": to }))
        })?;
        // Only now is it one that can be found. It is there also where that cannot be noted.
        if let Err(error) = told::<Value>(&json!({ "asks": "made", "at": made.at })) {
            eprintln!("intentic: when the browser was backed up could not be noted: {error}");
        }
        Ok(())
    });
    delete(&pack)?;
    done
}

/// The file `name` in `folder`, which has that name once `make` has made it whole.
fn make_in<T>(
    folder: &Path,
    name: &str,
    make: impl FnOnce(&File) -> io::Result<T>,
) -> io::Result<T> {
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
    let made = make(&file).and_then(|made| {
        // By a second name and not by another: that never takes the place of a file that is there.
        fs::hard_link(
            &unfinished,
            downloads::free_name(folder, Path::new(name), Path::exists),
        )?;
        Ok(made)
    });
    fs::remove_file(&unfinished)?;
    let made = made?;
    sync(folder)?;
    Ok(made)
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

/// The names in `folder`, and every name that changed before on its disk: XFS writes them down in the order they came. The app
/// waits for this as it starts, and [`sync`] waits for what every other program writes, which can be minutes' worth.
fn sync_names(folder: &Path) -> io::Result<()> {
    File::open(folder)?.sync_all()
}

fn restore(app: &AppHandle, path: &Path) -> io::Result<()> {
    state(app)?;
    may_end()?;
    saved(app)?;
    // Among those of the system no two states have one name, and this one never comes a second time.
    let state = uuid::Uuid::new_v4().simple().to_string();
    let its = place(&app.state::<Browser>().folder, &state);
    let file = File::open(path)?;
    fs::create_dir(&its)?;
    let ours = File::open(&its)?;
    let asked = json!({ "asks": "restore", "app": ours.as_raw_fd(), "from": file.as_raw_fd(), "state": state });
    let done = changes(app, &asked);
    if done.is_err() {
        let _ = delete(&its);
    }
    done
}

fn undo(app: &AppHandle) -> io::Result<()> {
    state(app)?;
    may_end()?;
    saved(app)?;
    changes(app, &json!({ "asks": "undo" }))
}

fn remove(app: &AppHandle) -> io::Result<()> {
    state(app)?;
    may_end()?;
    changes(app, &json!({ "asks": "forget" }))
}

/// Has the system change the state, and the app start again in that. An error is one that changed nothing.
fn changes(app: &AppHandle, asked: &Value) -> io::Result<()> {
    if let Err(error) = told::<Value>(asked) {
        if error.get_ref().is_some_and(|why| why.is::<No>()) {
            return Err(error);
        }
        // It may be decided all the same, and what is done here from now on would be in a state that is over.
        eprintln!(
            "intentic: whether the browser's state changes is said at the next start: {error}"
        );
    }
    // What the person did meanwhile is of the state that is left, and there is no other time to keep it.
    // allow(product-polling): nothing says when a disk that would not take it does again, and it ends after five seconds
    for _ in 0..10 {
        if save(app, true) {
            break;
        }
        std::thread::sleep(Duration::from_millis(500));
    }
    begin_again(app);
    Ok(())
}

/// The session starts the app again as soon as it has ended, and the browser with it.
fn begin_again(app: &AppHandle) {
    crate::launch::exiting(crate::launch::ExitCause::Restart);
    before_update(app, true);
    if unsaved_windows() > 0 {
        // That asks first.
        app.exit(0);
    } else {
        quit_now(app, 0);
    }
}

/// An error while there is something the app should not end under. Nobody is asked about that later.
fn may_end() -> io::Result<()> {
    if unsaved_windows() > 0 {
        return Err(io::Error::other("unsaved"));
    }
    if scripts::busy_except(&PREFETCH_RUNS) || project::busy() {
        return Err(io::Error::other("working"));
    }
    Ok(())
}

/// As the app starts, before it reads anything in `folder`: where what is this PC's is and what the browser keeps, and the state
/// the system has that in. None where it does not say, and then all of it is elsewhere until the app starts again, which it does
/// once that is said.
pub fn settle(app: &AppHandle, folder: PathBuf) -> (PathBuf, PathBuf, Option<String>) {
    if !container::is_wanted() {
        return (folder.clone(), folder, None);
    }
    match settled(&folder, SETTLES_WITHIN) {
        Ok((kept, state)) => (folder, kept, Some(state)),
        Err(error) => {
            eprintln!("intentic: which state the browser is in is not known, so it does not start: {error}");
            settle_later(app, folder);
            let nowhere = nowhere();
            (nowhere.clone(), nowhere, None)
        }
    }
}

fn nowhere() -> PathBuf {
    let session = std::env::var_os("XDG_RUNTIME_DIR").map(PathBuf::from);
    let nowhere = session.unwrap_or_else(std::env::temp_dir).join(NOWHERE);
    let _ = delete(&nowhere);
    if let Err(error) = fs::DirBuilder::new().mode(0o700).create(&nowhere) {
        eprintln!("intentic: nor is there a folder for as long: {error}");
    }
    nowhere
}

fn settled(folder: &Path, within: Duration) -> io::Result<(PathBuf, String)> {
    let system: Settled = told_within(&json!({ "asks": "settle" }), Some(within))?;
    Ok((follow(folder, &system)?, system.is))
}

/// Asks again until both the system and this half can say, and has the app start again. Not before: it would find itself here
/// once more.
fn settle_later(app: &AppHandle, folder: PathBuf) {
    let app = app.clone();
    std::thread::spawn(move || {
        let mut wait = AGAIN;
        // allow(product-polling): a system that could not say it does not call back once it can, and it is asked ever more rarely
        loop {
            std::thread::sleep(wait);
            wait = (wait * 2).min(AGAIN * 12);
            // It has to be up to end as it should, and somebody may be in the middle of something.
            if app.try_state::<HandedSetups>().is_none() || may_end().is_err() {
                continue;
            }
            match settled(&folder, SAYS_WITHIN) {
                Ok(_) => return begin_again(&app),
                Err(error) => eprintln!("intentic: which state the browser is in: {error}"),
            }
        }
    });
}

/// The folder of what the app keeps in `state`.
fn place(folder: &Path, state: &str) -> PathBuf {
    match state.strip_prefix(EMPTY_STATE).unwrap_or(state) {
        FIRST_STATE => folder.to_path_buf(),
        name => folder.join(format!("{AT}{name}")),
    }
}

/// What the app keeps is where this says from now on. Of the other states only the one it can go back to stays.
fn follow(folder: &Path, system: &Settled) -> io::Result<PathBuf> {
    let kept = place(folder, &system.is);
    if !is_there(&kept)? {
        if system.empty {
            // Nothing of the browser is to be left. That is so once: what the app keeps of this PC from then on is its own.
            for entry in fs::read_dir(folder)? {
                let entry = entry?;
                let name = entry.file_name();
                let is_another = system.doing && name.to_string_lossy().starts_with(AT);
                if !is_another && !STAYS.iter().any(|stays| name == *stays) {
                    delete(&entry.path())?;
                }
            }
            // Its folder says that it is done.
            sync_names(folder)?;
        }
        fs::create_dir(&kept)?;
        sync_names(folder)?;
    }
    if let Err(error) = tidy(folder, system, &kept) {
        eprintln!("intentic: something the browser kept before is there still: {error}");
    }
    Ok(kept)
}

/// Not for certain is an error: what is not there is taken for deleted.
fn is_there(path: &Path) -> io::Result<bool> {
    Ok(there(path.symlink_metadata())?.is_some())
}

/// What is of no state any more goes, and what an answer left that was cut off. The first error is said once the rest is gone.
fn tidy(folder: &Path, system: &Settled, kept: &Path) -> io::Result<()> {
    let before = (!system.before.is_empty()).then(|| place(folder, &system.before));
    let stays = |path: &Path| path == kept || before.as_deref() == Some(path);
    let mut over = Vec::new();
    for entry in fs::read_dir(folder)? {
        let path = entry?.path();
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        // The first one's: with what was of no use there (history.rs), and what the engines kept of it.
        let is_ours = |ours: &&str| {
            name.strip_prefix(*ours)
                .is_some_and(|rest| rest.is_empty() || rest.starts_with(".unreadable-"))
        };
        let is_firsts = OURS.iter().any(is_ours)
            || ["profile", "engine-profile"].contains(&&*name)
            || name.starts_with("profile-");
        let is_left = name.starts_with(AT) || name.starts_with(PACK);
        let is_over = is_left && !stays(&path) || is_firsts && !stays(folder);
        // The system may still be using one that it has not said anything of.
        if is_over && !system.doing {
            over.push(path);
        }
    }
    if kept != folder {
        // Somebody else made it maybe, and it is read and written as what it should be.
        for name in OURS {
            let path = kept.join(name);
            let is_wrong = there(path.symlink_metadata())?.is_some_and(|what| {
                match Path::new(name).extension() {
                    Some(_) => !what.is_file(),
                    None => !what.is_dir(),
                }
            });
            if is_wrong {
                over.push(path);
            }
        }
    }
    let gone: Vec<io::Result<()>> = over.iter().map(|path| delete(path)).collect();
    gone.into_iter().collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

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

    fn names(folder: &Path) -> Vec<String> {
        let all = fs::read_dir(folder).unwrap().flatten();
        let mut names: Vec<String> = all
            .map(|entry| entry.file_name().into_string().unwrap())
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

    /// Everything the browser reads as it starts goes along with its state or is this PC's, and a new file has to be given
    /// one of the two.
    #[test]
    fn it_is_known_of_every_file_whether_it_goes_along() {
        const THIS_PCS: [&str; 4] = ["activity.json", "agents.json", "blocker", "downloads.json"];
        let load = include_str!("../../browser.rs");
        let load = &load[load.find("pub fn load(").unwrap()..];
        let load = &load[..load.find("fn hosts(").unwrap()];
        let read = |start: &str| -> Vec<&str> {
            let rest = load.split(start).skip(1);
            rest.filter_map(|rest| rest.split('"').next()).collect()
        };
        let mut goes = read("kept.join(\"");
        // The older engine's stays with its state, and the system has the sign-ins of it by now.
        goes.retain(|name| *name != "profile");
        // It reads these itself (scripts.rs).
        goes.push("scripts");
        goes.sort_unstable();
        assert_eq!(goes, OURS);
        let stays = read("folder.join(\"");
        assert!(stays.len() >= THIS_PCS.len(), "{stays:?}");
        for name in stays {
            assert!(STAYS.contains(&name) || THIS_PCS.contains(&name), "{name}");
        }
    }

    #[test]
    fn what_comes_back_is_beside_what_was_and_neither_changes() {
        let folder = at("settle");
        put(
            &folder,
            &[
                ("history.json", "old"),
                ("reading/a", "old"),
                ("profile/cookies", "old"),
                ("profile-2/cookies", "old"),
                ("engine-profile/web/Cookies", "old"),
                ("session.json.unreadable-5", "old"),
                ("reading.unreadable-5/a", "old"),
                ("agents.json", "here"),
                ("at-b/history.json", "new"),
                ("pack-1/a", ""),
            ],
        );
        // Nothing changes until the system says so, and what it may still be using stays.
        let doing = Settled {
            doing: true,
            ..system("first", "")
        };
        assert_eq!(follow(&folder, &doing).unwrap(), folder);
        let all = names(&folder);
        assert_eq!(all.len(), 10, "{all:?}");
        let b = follow(&folder, &system("b", "first")).unwrap();
        assert_eq!(read(b.join("history.json")).as_deref(), Some("new"));
        assert_eq!(names(&b), ["history.json"]);
        assert_eq!(names(&folder).len(), 9);
        assert_eq!(read(folder.join("reading/a")).as_deref(), Some("old"));
        // A day of use, and back.
        put(&b, &[("history.json", "newer")]);
        assert_eq!(follow(&folder, &system("first", "b")).unwrap(), folder);
        assert_eq!(read(folder.join("history.json")).as_deref(), Some("old"));
        assert_eq!(read(b.join("history.json")).as_deref(), Some("newer"));
        // And once its week is over, but not under what the system does right then.
        let doing = Settled {
            doing: true,
            ..system("b", "")
        };
        assert_eq!(follow(&folder, &doing).unwrap(), b);
        assert_eq!(names(&folder).len(), 9);
        assert_eq!(follow(&folder, &system("b", "")).unwrap(), b);
        assert_eq!(names(&folder), ["agents.json", "at-b"]);
        fs::remove_dir_all(folder).unwrap();
    }

    /// Whatever the system does, and whether the app came to start in between or not: it finds what it left in the state that
    /// is, or what came with it, and nothing of any other.
    #[test]
    fn each_state_has_its_own_through_every_order_of_things() {
        const WAYS: usize = 8;
        for order in 0..WAYS.pow(3) {
            let folder = at("orders");
            put(&folder, &[("history.json", "began")]);
            let mut has = std::collections::HashMap::from([("first".to_string(), "began".into())]);
            let (mut is, mut before) = ("first".to_string(), String::new());
            for step in 0..3u32 {
                let way = order / WAYS.pow(step) % WAYS;
                let bare = is.trim_start_matches(EMPTY_STATE).to_string();
                match way % 4 {
                    0 => {
                        before = bare;
                        is = format!("s{step}");
                        let came = format!("came with {is}");
                        put(&folder.join(format!("at-{is}")), &[("history.json", &came)]);
                        has.insert(is.clone(), came);
                    }
                    1 if !before.is_empty() => {
                        is = std::mem::replace(&mut before, bare);
                    }
                    2 => {
                        is = format!("{EMPTY_STATE}s{step}");
                        before.clear();
                    }
                    _ => before.clear(),
                }
                if way < 4 && step < 2 {
                    continue;
                }
                let system = Settled {
                    empty: is.starts_with(EMPTY_STATE),
                    ..system(&is, &before)
                };
                let kept = follow(&folder, &system).unwrap();
                let its = is.trim_start_matches(EMPTY_STATE);
                assert_eq!(
                    read(kept.join("history.json")).as_ref(),
                    has.get(its),
                    "{order}: {is} after {before}"
                );
                let used = format!("used in {step}");
                put(&kept, &[("history.json", &used)]);
                has.insert(its.to_string(), used);
                let left = names(&folder);
                let states = left.iter().filter(|name| name.starts_with(AT)).count();
                assert!(states <= 2, "{order}: {left:?}");
            }
            fs::remove_dir_all(folder).unwrap();
        }
    }

    #[test]
    fn only_what_should_be_a_file_or_a_folder_there_comes_in() {
        let folder = at("odd");
        put(
            &folder,
            &[
                ("looks.json", "old"),
                ("sandboxes.json", "mine"),
                ("at-b/history.json/a", "x"),
                ("at-b/reading", "x"),
                ("at-b/accounts.json", "new"),
            ],
        );
        std::os::unix::fs::symlink("/etc/passwd", folder.join("at-b/icons.json")).unwrap();
        let b = follow(&folder, &system("b", "")).unwrap();
        assert_eq!(names(&b), ["accounts.json"]);
        assert_eq!(names(&folder), ["at-b", "sandboxes.json"]);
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
                ("at-a/history.json", "it"),
                ("at-coming/history.json", "new"),
                ("reading/a", "it"),
                ("profile/cookies", "it"),
                ("profile-2/cookies", "it"),
                ("engine-profile/web/Cookies", "it"),
                ("something-new", "it"),
                ("translate/en-de/model", "it"),
            ],
        );
        let mut system = Settled {
            empty: true,
            doing: true,
            ..system("none-1", "")
        };
        let kept = follow(&folder, &system).unwrap();
        assert!(names(&kept).is_empty());
        // A backup that is on its way in is nothing that was to be removed.
        let coming = ["at-1", "at-a", "at-coming", "sandboxes.json", "translate"];
        assert_eq!(names(&folder), coming);
        // What is there by then is kept, the PC's own too.
        put(&folder, &[("activity.json", "since")]);
        put(&kept, &[("history.json", "since")]);
        system.doing = false;
        assert_eq!(follow(&folder, &system).unwrap(), kept);
        assert_eq!(read(kept.join("history.json")).as_deref(), Some("since"));
        let after = ["activity.json", "at-1", "sandboxes.json", "translate"];
        assert_eq!(names(&folder), after);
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
        let failed = make_in(&folder, name, |mut file| -> io::Result<()> {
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
