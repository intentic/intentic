//! WHAT A SITE GAVE THE PERSON TO KEEP: each download as its page's list shows it (the web's local/browser/downloads/), from
//! the press that began it, and once more as a notification when it is whole. A download is known by the file it goes to,
//! which no two have at once; the engine says of that file how far it is (engine/page.rs; WebView2, webview2.rs). WebKitGTK
//! says only that it began and ended (pages.rs `saves`), and WKWebView is asked nothing, so there is no list with it.
//!
//! They go to the person's Downloads. On Intentic OS that folder is also in the sandbox the PC came with
//! (`_hosts/ic/src/os/policy/downloads.blood`), so what a private window keeps goes to one beside it that no sandbox has. Its
//! downloads are in no list but that window's own, which ends with it.

pub mod filed;
mod install;
pub mod pass;
pub mod send;
#[cfg(any(windows, test))]
mod told;
#[cfg(windows)]
mod webview2;

use super::drops::{self, Onto};
use super::view::{self, View};
use super::{asking, moving, refused, save_soon, screen, Browser};
use crate::notice::FILE;
use crate::setup_link::{NoticeArgs, NoticeKind};
pub use send::browser_download_send;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};
#[cfg(windows)]
pub use webview2::{keeps, left, watch, window_closes, window_gone};

const EVENT: &str = "browser://downloads";

/// The newest this many are listed. The files of the others stay where they are.
const KEPT: usize = 100;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum State {
    Going,
    Done,
    Failed,
    Stopped,
}

/// How far one is on its way to a sandbox.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Sent {
    /// What the person calls the sandbox.
    name: String,
    sent: u64,
    state: State,
    /// Where in its workspace the file now is.
    #[serde(skip_serializing_if = "Option::is_none")]
    path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    why: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Download {
    id: u32,
    file: PathBuf,
    /// The site it is from, by its host.
    from: Option<String>,
    /// What the page it was begun on is called.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    page: Option<String>,
    /// Where the person put it in the sandbox this computer came with (filed.rs).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    to: Option<String>,
    /// Epoch milliseconds.
    at: u64,
    received: u64,
    total: Option<u64>,
    state: State,
    /// Begun since the app was.
    #[serde(skip)]
    is_new: bool,
    /// The private window it is of.
    #[serde(skip)]
    private: Option<String>,
    #[serde(skip)]
    sent: Option<Sent>,
}

/// One as a page's list draws it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shown {
    id: u32,
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    from: Option<String>,
    at: u64,
    received: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    total: Option<u64>,
    state: State,
    /// Its file was whole, and is not there any more.
    gone: bool,
    /// Where it went instead: its path in the workspace of the sandbox this computer came with (filed.rs).
    #[serde(skip_serializing_if = "Option::is_none")]
    filed: Option<String>,
    /// The folder there that it seems to belong in.
    #[serde(skip_serializing_if = "Option::is_none")]
    suggested: Option<String>,
    /// A press on it installs an app (install.rs).
    installs: bool,
    is_new: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    sent: Option<Sent>,
}

impl Download {
    fn shown(&self, said: &filed::Filed) -> Shown {
        let is_away = self.state == State::Done && !self.file.exists();
        let filed = said.path(self).filter(|_| is_away);
        Shown {
            id: self.id,
            name: name_of(&self.file),
            from: self.from.clone(),
            at: self.at,
            received: self.received,
            total: self.total,
            state: self.state,
            gone: is_away && filed.is_none(),
            filed,
            suggested: said.suggested(self).filter(|_| !is_away),
            installs: install::by(self).is_some(),
            is_new: self.is_new,
            sent: self.sent.clone(),
        }
    }
}

fn name_of(file: &Path) -> String {
    file.file_name()
        .unwrap_or(file.as_os_str())
        .to_string_lossy()
        .into_owned()
}

/// Whether both are one place on this computer's disk: to Windows a name is the same in capitals.
fn is_one(one: &Path, other: &Path) -> bool {
    let folded = |path: &Path| path.to_string_lossy().to_lowercase();
    one == other || (cfg!(windows) && folded(one) == folded(other))
}

/// Newest first.
pub struct Downloads {
    file: PathBuf,
    list: Vec<Download>,
    next: u32,
    unsaved: bool,
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
impl Downloads {
    /// What is in `file`; nothing where it cannot be read. One that was on its way as the app ended did not arrive.
    pub fn load(file: PathBuf) -> Self {
        let mut list: Vec<Download> = super::history::read(&file).unwrap_or_default();
        for one in &mut list {
            if one.state == State::Going {
                one.state = State::Failed;
            }
        }
        Downloads {
            next: list.iter().map(|one| one.id + 1).max().unwrap_or(1),
            file,
            list,
            unsaved: false,
        }
    }

    fn begin(&mut self, file: PathBuf, from: Option<String>, private: Option<String>, at: u64) {
        // One by that name was here, and its file is not any more.
        self.list.retain(|one| !is_one(&one.file, &file));
        let id = self.next;
        self.next += 1;
        self.list.insert(
            0,
            Download {
                id,
                file,
                from,
                page: None,
                to: None,
                at,
                received: 0,
                total: None,
                state: State::Going,
                is_new: true,
                private,
                sent: None,
            },
        );
        let mut place = 0;
        self.list.retain(|one| {
            place += 1;
            place <= KEPT || one.state == State::Going
        });
        self.unsaved = true;
    }

    /// Whether one is on its way to `file`, which has another name on the disk until it is whole.
    fn takes(&self, file: &Path) -> bool {
        self.list
            .iter()
            .any(|one| one.state == State::Going && is_one(&one.file, file))
    }

    /// The one to `file` is so far. Whether there is one it is news of.
    fn heard(&mut self, file: &Path, received: u64, total: Option<u64>, state: State) -> bool {
        let going = self
            .list
            .iter_mut()
            .find(|one| one.state == State::Going && one.file == file);
        let Some(one) = going else {
            return false;
        };
        (one.received, one.total, one.state) = (received, total, state);
        self.unsaved |= state != State::Going;
        true
    }

    /// One in the list of the window `of`, a private one's by its label.
    fn get(&mut self, id: u32, of: Option<&str>) -> Option<&mut Download> {
        self.list
            .iter_mut()
            .find(|one| one.id == id && one.private.as_deref() == of)
    }

    fn shown(&self, of: Option<&str>) -> Vec<Shown> {
        let said = filed::said();
        self.list
            .iter()
            .filter(|one| one.private.as_deref() == of)
            .map(|one| one.shown(&said))
            .collect()
    }

    /// The page the one to `file` was begun on is called so.
    fn called(&mut self, file: &Path, page: Option<String>) {
        if let Some(one) = self.list.iter_mut().find(|one| one.file == file) {
            one.page = page;
        }
    }

    /// Who installs the app in the one that went to `file`.
    fn installs(&self, file: &Path) -> Option<install::By> {
        install::by(self.list.iter().find(|one| one.file == file)?)
    }

    /// Those of the window `of` are listed no more, or only `id`; one on its way stays.
    fn forget(&mut self, id: Option<u32>, of: Option<&str>) {
        self.list.retain(|one| {
            one.state == State::Going
                || one.private.as_deref() != of
                || id.is_some_and(|id| one.id != id)
        });
        self.unsaved = true;
    }

    /// The private windows that are still there are these.
    fn keep(&mut self, is_there: impl Fn(&str) -> bool) {
        self.list
            .retain(|one| one.private.as_deref().is_none_or(&is_there));
    }

    pub fn any_going(&self) -> bool {
        self.list.iter().any(|one| one.state == State::Going)
    }

    /// The engine that had them ended.
    fn broke(&mut self) {
        for one in &mut self.list {
            if one.state == State::Going {
                one.state = State::Failed;
                self.unsaved = true;
            }
        }
    }

    /// What the file should hold and where, when it does not hold it yet. Taken as saved.
    pub fn unsaved(&mut self) -> Option<(PathBuf, Vec<u8>)> {
        if !std::mem::take(&mut self.unsaved) {
            return None;
        }
        let kept: Vec<&Download> = self
            .list
            .iter()
            .filter(|one| one.private.is_none())
            .collect();
        Some((self.file.clone(), serde_json::to_vec(&kept).ok()?))
    }

    /// The file does not hold it after all.
    pub fn not_saved(&mut self) {
        self.unsaved = true;
    }
}

/* WHERE THEY GO. */

/// The folder for what a page hands over: the one the person's system names, or the one every other calls it by. A private
/// window's on Intentic OS is another (above).
#[cfg(any(windows, target_os = "linux"))]
pub(super) fn folder(app: &AppHandle, is_private: bool) -> Option<PathBuf> {
    let paths = app.path();
    let folder = paths
        .download_dir()
        .or_else(|_| paths.home_dir().map(|home| home.join("Downloads")))
        .ok()?;
    let folder = if is_private && screen::label().is_some() {
        beside(&folder)
    } else {
        folder
    };
    std::fs::create_dir_all(&folder).ok()?;
    Some(folder)
}

/// Pure.
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
fn beside(folder: &Path) -> PathBuf {
    folder.with_file_name(format!("{} (private)", name_of(folder)))
}

/// `name` in `folder`, or with a number before its extension while that is taken. Pure but for `taken`.
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
pub fn free_name(folder: &Path, name: &Path, taken: impl Fn(&Path) -> bool) -> PathBuf {
    // A name a site gave, never a path: `../../.bashrc` lands in Downloads as `.bashrc`.
    let name = Path::new(name.file_name().unwrap_or_else(|| "download".as_ref()));
    let stem = name
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    let extension = name
        .extension()
        .map(|extension| format!(".{}", extension.to_string_lossy()))
        .unwrap_or_default();
    std::iter::once(folder.join(name))
        .chain((1..).map(|count| folder.join(format!("{stem} ({count}){extension}"))))
        .find(|path| !taken(path))
        .unwrap_or_else(|| folder.join(name))
}

/// A download begins, of tab `page`, by `name`: where it goes.
#[cfg(target_os = "linux")]
pub fn begin(app: &AppHandle, page: Option<u32>, url: &str, name: &Path) -> Option<PathBuf> {
    begins(app, page, url, name, None)
}

/// The same by the name `name` has in `picked`, a folder the person said: over what is there by that name, as they were asked.
#[cfg(any(windows, target_os = "linux"))]
fn begins(
    app: &AppHandle,
    page: Option<u32>,
    url: &str,
    name: &Path,
    picked: Option<&Path>,
) -> Option<PathBuf> {
    let browser = app.state::<Browser>();
    let (at, called, private) = page
        .and_then(|page| {
            browser.with_host_of(page, |label, host| {
                let tab = host.tabs.get(page);
                let at = tab.map(|tab| tab.url.clone());
                let called = tab.and_then(|tab| tab.title.clone());
                let private = host.private.is_some().then(|| label.to_string());
                (at, called, private)
            })
        })
        .unwrap_or_default();
    // The page it was on says more to the person than the machine that had the file.
    let from = [at.as_deref(), Some(url)]
        .into_iter()
        .flatten()
        .find_map(|at| super::address::web(at)?.host_str().map(str::to_string));
    let folder = match picked {
        Some(folder) => folder.to_path_buf(),
        None => folder(app, private.is_some())?,
    };
    let is_there = |path: &Path| picked.is_none() && path.exists();
    let file = {
        let mut downloads = browser.downloads();
        let file = free_name(&folder, name, |path| {
            is_there(path) || downloads.takes(path)
        });
        downloads.begin(file.clone(), from, private, super::now());
        downloads.called(&file, called);
        file
    };
    save_soon(app);
    tell(app);
    Some(file)
}

/// The one to `file` is so far.
#[cfg(any(windows, target_os = "linux"))]
pub fn heard(app: &AppHandle, file: &Path, received: u64, total: Option<u64>, state: State) {
    let is_news = app
        .state::<Browser>()
        .downloads()
        .heard(file, received, total, state);
    if !is_news {
        return;
    }
    if state != State::Going {
        save_soon(app);
    }
    if state == State::Done {
        let installs = app.state::<Browser>().downloads().installs(file);
        if let Some(args) = words(file, installs.is_some()) {
            crate::notice::show(app, args);
        }
    }
    tell(app);
}

/// The engine's program ended, and what it was fetching with it.
#[cfg(target_os = "linux")]
pub fn broke(app: &AppHandle) {
    app.state::<Browser>().downloads().broke();
    super::printing::broke(app);
    tell(app);
}

/// The person forgets where they were, which the list would still tell. The files stay.
pub fn forget_all(app: &AppHandle) {
    app.state::<Browser>().downloads().forget(None, None);
    tell(app);
}

/* WHAT THE PERSON SEES OF THEM. */

#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
fn words(file: &Path, installs: bool) -> Option<NoticeArgs> {
    let at = file.to_str()?;
    let folder = name_of(file.parent()?);
    let body = match installs {
        true => "Ready to install".to_string(),
        false => format!("Saved to {folder}"),
    };
    Some(NoticeArgs {
        key: format!("download:{at}"),
        kind: NoticeKind::Finished,
        title: name_of(file),
        body: Some(body),
        path: Some(format!("{FILE}{at}")),
        silent: true,
    })
}

/// The press on that: `file` in a tab of the window used last, or what installs the app in it.
pub fn open(app: &AppHandle, file: PathBuf) {
    let Some(label) = asking::newest_window(app) else {
        return;
    };
    let installs = app.state::<Browser>().downloads().installs(&file);
    match installs.map(|by| install::run(app, &label, &file, &by)) {
        // What it opened is in front of the browser, and stays there.
        Some(Ok(())) if !crate::machine::is_intentic_os() => return,
        Some(Ok(())) => {}
        Some(Err(_)) | None => drops::open(app, Onto::Host(label.clone()), vec![file]),
    }
    moving::raise(app, &label);
}

/// Which list window `label` has: its own where it is private.
fn list_of(browser: &Browser, label: &str) -> Option<String> {
    browser
        .hosts()
        .get(label)
        .is_some_and(|host| host.private.is_some())
        .then(|| label.to_string())
}

/// Each page its list as it is now.
fn tell(app: &AppHandle) {
    let browser = app.state::<Browser>();
    let hosts: Vec<(String, bool)> = browser
        .hosts()
        .iter()
        .map(|(label, host)| (label.clone(), host.private.is_some()))
        .collect();
    let lists: Vec<(String, Vec<Shown>)> = {
        let mut downloads = browser.downloads();
        downloads.keep(|private| hosts.iter().any(|(label, _)| label == private));
        #[cfg(target_os = "linux")]
        filed::note(&downloads.list);
        hosts
            .into_iter()
            .map(|(label, is_private)| {
                let list = downloads.shown(is_private.then_some(label.as_str()));
                (label, list)
            })
            .collect()
    };
    for (label, list) in lists {
        view::say(app, &label, EVENT, list);
    }
}

/// The downloads of the window that asks; none at all where the engine says nothing of them.
#[tauri::command]
pub async fn browser_downloads(webview: View) -> Result<Option<Vec<Shown>>, String> {
    refused(&webview)?;
    let browser = webview.app_handle().state::<Browser>();
    let of = list_of(&browser, webview.label());
    #[cfg(target_os = "linux")]
    {
        filed::follow(webview.app_handle());
        filed::note(&browser.downloads().list);
    }
    let list = browser.downloads().shown(of.as_deref());
    Ok(cfg!(any(windows, target_os = "linux")).then_some(list))
}

/// What is done with one. `Folder` shows where it is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Does {
    Stop,
    Open,
    Folder,
    /// Out of the list; its file stays.
    Forget,
}

#[tauri::command]
pub async fn browser_download_act(webview: View, id: u32, does: Does) -> Result<(), String> {
    refused(&webview)?;
    let app = webview.app_handle();
    let browser = app.state::<Browser>();
    let of = list_of(&browser, webview.label());
    let (file, state, filed, installs) = browser
        .downloads()
        .get(id, of.as_deref())
        .map(|one| {
            let filed = filed::said().path(one);
            (one.file.clone(), one.state, filed, install::by(one))
        })
        .ok_or("That download is not in the list any more.")?;
    if let Some(by) = installs.filter(|_| does == Does::Open) {
        return install::run(app, webview.label(), &file, &by);
    }
    let shows = match does {
        Does::Stop => {
            if state == State::Going {
                #[cfg(target_os = "linux")]
                super::engine::stop_fetch(app, &file);
                #[cfg(windows)]
                webview2::stop(app, &file);
            }
            return Ok(());
        }
        Does::Forget => {
            browser.downloads().forget(Some(id), of.as_deref());
            save_soon(app);
            tell(app);
            return Ok(());
        }
        // It is one of the sandbox's own files by now.
        Does::Open if !file.exists() && filed.is_some() => {
            return filed::show(app, webview.label(), filed.as_deref());
        }
        Does::Open => (state == State::Done).then_some(file),
        Does::Folder => file.parent().map(Path::to_path_buf),
    };
    if let Some(file) = shows.filter(|file| file.exists()) {
        drops::open(app, Onto::Host(webview.label().to_string()), vec![file]);
        return Ok(());
    }
    // Drawn as gone from here on.
    tell(app);
    Err("That file is not there any more.".into())
}

/// Empties the list of the window that asks, but for what is on its way. The files stay.
#[tauri::command]
pub async fn browser_downloads_clear(webview: View) -> Result<(), String> {
    refused(&webview)?;
    let app = webview.app_handle();
    let browser = app.state::<Browser>();
    let of = list_of(&browser, webview.label());
    browser.downloads().forget(None, of.as_deref());
    save_soon(app);
    tell(app);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn empty() -> Downloads {
        Downloads::load(PathBuf::from("/nowhere/downloads.json"))
    }

    fn names(list: &[Shown]) -> Vec<&str> {
        list.iter().map(|one| one.name.as_str()).collect()
    }

    #[test]
    fn a_download_is_said_by_its_name_and_leads_to_its_file() {
        let said = words(Path::new("/home/a/Downloads/report (1).pdf"), false).unwrap();
        assert_eq!(said.title, "report (1).pdf");
        assert_eq!(said.body.as_deref(), Some("Saved to Downloads"));
        let path = said.path.unwrap();
        assert_eq!(
            path.strip_prefix(FILE),
            Some("/home/a/Downloads/report (1).pdf")
        );
        let said = words(Path::new("/home/a/Downloads/Setup.exe"), true).unwrap();
        assert_eq!(said.body.as_deref(), Some("Ready to install"));
    }

    #[test]
    fn a_download_never_writes_over_a_file_or_another_or_leaves_the_folder() {
        let mut downloads = empty();
        let folder = Path::new("/d");
        downloads.begin("/d/a.tar.gz".into(), None, None, 1);
        let there = |path: &Path| path == Path::new("/d/a.tar (1).gz") || downloads.takes(path);
        let free = |name: &str| free_name(folder, name.as_ref(), there);
        assert_eq!(free("b.pdf"), Path::new("/d/b.pdf"));
        assert_eq!(free("a.tar.gz"), Path::new("/d/a.tar (2).gz"));
        assert_eq!(free("../../.bashrc"), Path::new("/d/.bashrc"));
        assert_eq!(free(".."), Path::new("/d/download"));
        assert_eq!(beside(folder), Path::new("/d (private)"));
    }

    #[test]
    fn one_is_heard_of_until_it_ends() {
        let mut downloads = empty();
        let file = Path::new("/d/a.pdf");
        downloads.begin(file.into(), Some("a.test".into()), None, 5);
        assert!(downloads.heard(file, 10, Some(40), State::Going));
        assert_eq!(downloads.shown(None)[0].received, 10);
        assert!(downloads.heard(file, 40, Some(40), State::Done));
        assert!(!downloads.heard(file, 0, None, State::Failed));
        let shown = &downloads.shown(None)[0];
        assert_eq!((shown.state, shown.gone), (State::Done, true));
        // The same name again, once the file was taken away.
        downloads.begin(file.into(), None, None, 6);
        assert_eq!(names(&downloads.shown(None)), ["a.pdf"]);
    }

    #[test]
    fn a_private_windows_are_its_own_and_go_with_it() {
        let mut downloads = empty();
        downloads.begin("/d/mine.pdf".into(), None, None, 1);
        downloads.begin("/p/secret.pdf".into(), None, Some("browser-4".into()), 2);
        assert_eq!(names(&downloads.shown(None)), ["mine.pdf"]);
        assert_eq!(names(&downloads.shown(Some("browser-4"))), ["secret.pdf"]);
        assert!(downloads.get(2, None).is_none() && downloads.get(2, Some("browser-4")).is_some());
        let (_, saved) = downloads.unsaved().unwrap();
        assert!(!String::from_utf8(saved).unwrap().contains("secret"));
        assert!(downloads.unsaved().is_none());
        downloads.keep(|label| label != "browser-4");
        assert!(downloads.shown(Some("browser-4")).is_empty());
        assert_eq!(names(&downloads.shown(None)), ["mine.pdf"]);
    }

    #[test]
    fn what_is_on_its_way_stays_listed_and_has_failed_after_a_start() {
        let mut downloads = empty();
        for (nth, name) in ["/d/a", "/d/b", "/d/c"].into_iter().enumerate() {
            downloads.begin(name.into(), None, None, nth as u64);
        }
        downloads.heard(Path::new("/d/a"), 1, None, State::Done);
        downloads.heard(Path::new("/d/b"), 1, None, State::Stopped);
        downloads.forget(Some(1), None);
        assert_eq!(names(&downloads.shown(None)), ["c", "b"]);
        downloads.forget(None, None);
        assert_eq!(names(&downloads.shown(None)), ["c"]);
        let file = std::env::temp_dir().join(format!("downloads-{}.json", uuid::Uuid::new_v4()));
        std::fs::write(&file, downloads.unsaved().unwrap().1).unwrap();
        let mut again = Downloads::load(file.clone());
        std::fs::remove_file(file).unwrap();
        let shown = again.shown(None);
        assert_eq!((shown[0].state, shown[0].is_new), (State::Failed, false));
        again.begin("/d/d".into(), None, None, 9);
        assert_eq!(again.shown(None)[0].id, 4);
    }

    #[test]
    fn the_oldest_go_but_never_one_on_its_way() {
        let mut downloads = empty();
        downloads.begin("/d/film".into(), None, None, 0);
        for nth in 0..KEPT + 5 {
            let file = PathBuf::from(format!("/d/{nth}"));
            downloads.begin(file.clone(), None, None, 1);
            downloads.heard(&file, 1, None, State::Done);
        }
        let shown = downloads.shown(None);
        assert_eq!(shown.len(), KEPT + 1);
        assert_eq!(shown[KEPT].name, "film");
    }
}
