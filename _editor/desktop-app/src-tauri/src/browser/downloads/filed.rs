//! WHERE THE SANDBOX THIS COMPUTER CAME WITH PUT THEM (2026-12-29). On Intentic OS that sandbox has the person's Downloads too
//! (`_hosts/ic/src/os/policy/downloads.blood`), and moves what belongs in a folder of its workspace there, so a file that is
//! whole may be gone from here a moment later, and the list says where it is. The two tell each other in two hidden notes in
//! the folder, which neither has to be running for (the sandbox's filing/pc/pc-notes.ts): what was downloaded and what was
//! pressed goes in one, and where each is comes in the other.
//!
//! Whoever is in the sandbox can write there, and what is written here is read by this app with the person's own rights. So a
//! note is a stranger's: never followed through a link, never read past a size, and put in place whole, over whatever is there.

#[cfg(target_os = "linux")]
mod notes;

use super::{list_of, name_of, tell, Download, State};
use crate::browser::view::View;
use crate::browser::{editor, refused, save_soon, Browser};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};
use tauri::{AppHandle, Manager};

#[cfg(target_os = "linux")]
const ARRIVED: &str = ".intentic-arrived.json";
#[cfg(target_os = "linux")]
const FILED: &str = ".intentic-filed.json";

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Filing {
    /// Files go to their folder as they arrive.
    On,
    #[default]
    Off,
    /// Off, and there are enough of them here to see what it would do.
    Offer,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
struct Record {
    name: String,
    at: u64,
    /// Where it is in the sandbox's workspace, once it left the folder.
    path: Option<String>,
    /// The folder it seems to belong in while it is here.
    suggested: Option<String>,
}

/// What the sandbox last said.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
pub(super) struct Filed {
    filing: Filing,
    files: Vec<Record>,
}

impl Filed {
    fn of(&self, one: &Download) -> Option<&Record> {
        let name = name_of(&one.file);
        self.files
            .iter()
            .find(|record| record.at == one.at && record.name == name)
    }

    /// Where `one` is in the workspace.
    pub(super) fn path(&self, one: &Download) -> Option<String> {
        self.of(one)?.path.clone()
    }

    pub(super) fn suggested(&self, one: &Download) -> Option<String> {
        self.of(one)?.suggested.clone()
    }
}

/// What the sandbox is told of one.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
#[derive(Debug, Serialize)]
struct Arrival<'a> {
    name: String,
    at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    from: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    page: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    to: Option<&'a str>,
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
#[derive(Debug, Serialize)]
struct Arrivals<'a> {
    files: Vec<Arrival<'a>>,
}

/// What there is to say of `list`: those that are whole and went to `folder`, but for a private window's. Pure.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn arrivals(list: &[Download], folder: &Path) -> Vec<u8> {
    let files = list
        .iter()
        .filter(|one| one.state == State::Done && one.private.is_none())
        .filter(|one| one.file.parent() == Some(folder))
        .map(|one| Arrival {
            name: name_of(&one.file),
            at: one.at,
            from: one.from.as_deref(),
            page: one.page.as_deref(),
            to: one.to.as_deref(),
        })
        .collect();
    serde_json::to_vec(&Arrivals { files }).unwrap_or_default()
}

/* AS THE APP HAS IT. */

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
struct Held {
    folder: PathBuf,
    /// What was last written there.
    told: Vec<u8>,
    /// What the sandbox last said; none where it is one that says nothing yet.
    said: Option<Filed>,
}

static HELD: Mutex<Option<Held>> = Mutex::new(None);

fn held() -> MutexGuard<'static, Option<Held>> {
    HELD.lock().unwrap_or_else(PoisonError::into_inner)
}

/// What the sandbox last said; nothing on any other computer than one that came with it.
pub(super) fn said() -> Filed {
    held()
        .as_ref()
        .and_then(|held| held.said.clone())
        .unwrap_or_default()
}

/// What that sandbox knows `one` as: its path in the workspace, or in the person's Downloads what its list has it under
/// (filing/pc/pc-desk.ts there). None where it says nothing of them, and of one it does not have.
pub(super) fn known_as(one: &Download) -> Option<String> {
    let held = held();
    let held = held.as_ref()?;
    called(one, &held.folder, held.said.as_ref()?, one.file.exists())
}

/// Pure.
fn called(one: &Download, folder: &Path, said: &Filed, is_here: bool) -> Option<String> {
    if !is_here {
        return said.path(one);
    }
    let is_told = one.private.is_none() && one.file.parent() == Some(folder);
    is_told.then(|| format!("pc:{}/{}", one.at, name_of(&one.file)))
}

/// The list is `list` now: the sandbox is told what is news to it.
#[cfg(target_os = "linux")]
pub(super) fn note(list: &[Download]) {
    let mut held = held();
    let Some(held) = held.as_mut() else {
        return;
    };
    let bytes = arrivals(list, &held.folder);
    if bytes == held.told {
        return;
    }
    match notes::write(&held.folder, ARRIVED, &bytes) {
        Ok(()) => held.told = bytes,
        Err(error) => {
            eprintln!(
                "intentic: this computer's sandbox could not be told what was downloaded: {error}"
            );
        }
    }
}

/// From the first look at the list on, what the sandbox says is heard as it is written. Only the sandbox a computer came with
/// has the folder.
#[cfg(target_os = "linux")]
pub(super) fn follow(app: &AppHandle) {
    if !crate::machine::is_intentic_os() || held().is_some() {
        return;
    }
    let Some(folder) = super::folder(app, false) else {
        return;
    };
    let news = match notes::news_of(&folder) {
        Ok(news) => news,
        Err(error) => {
            eprintln!("intentic: where this computer's sandbox puts what is downloaded is not known: {error}");
            return;
        }
    };
    *held() = Some(Held {
        said: heard(&folder),
        told: notes::read(&folder, ARRIVED).unwrap_or_default(),
        folder: folder.clone(),
    });
    let app = app.clone();
    std::thread::spawn(move || {
        while let Ok(names) = notes::next(&news) {
            if !names.iter().any(|name| name == FILED.as_bytes()) {
                continue;
            }
            let now = heard(&folder);
            let is_news = held().as_mut().is_some_and(|held| {
                let is_news = held.said != now;
                held.said = now;
                is_news
            });
            if is_news {
                tell(&app);
            }
        }
    });
}

#[cfg(target_os = "linux")]
fn heard(folder: &Path) -> Option<Filed> {
    notes::read(folder, FILED).and_then(|bytes| serde_json::from_slice(&bytes).ok())
}

/* WHAT THE PERSON PRESSES. */

/// Where the page of the sandbox's own that shows `path` of its workspace is; without one, its files with what arrived. Pure.
fn page_on(sandbox: &str, path: Option<&str>) -> String {
    let Some(path) = path else {
        return format!("/s/{sandbox}/workspace?show=downloads");
    };
    let path: Vec<String> = path.split('/').map(super::send::encoded).collect();
    format!("/s/{sandbox}/workspace/{}", path.join("/"))
}

/// Where the page that installs the app in `there` is, a file as [`known_as`] has it. Its files with what arrived are what
/// a sandbox from before 2026-12-31 makes of it. Pure.
fn install_on(sandbox: &str, there: &str) -> String {
    let there = super::send::encoded(there);
    format!("/s/{sandbox}/workspace?show=downloads&install={there}")
}

/// The page of the sandbox this computer came with that `page` names of it, in a tab of window `label`.
fn go(app: &AppHandle, label: &str, page: impl Fn(&str) -> String) -> Result<(), String> {
    let own = crate::own_sandbox::own(app)
        .filter(|own| own.making.is_none())
        .ok_or("This PC's own sandbox is not there now.")?;
    editor::open(app, label, &page(&own.id), None);
    Ok(())
}

/// Shows `path` of the workspace of the sandbox this computer came with, in a tab of window `label`.
pub fn show(app: &AppHandle, label: &str, path: Option<&str>) -> Result<(), String> {
    go(app, label, |sandbox| page_on(sandbox, path))
}

/// Has the app in `there` installed, asked in a tab of window `label`.
pub(super) fn show_install(app: &AppHandle, label: &str, there: &str) -> Result<(), String> {
    go(app, label, |sandbox| install_on(sandbox, there))
}

/// Whether what is downloaded is filed, by the sandbox this computer came with; none where there is no such sandbox to say.
#[tauri::command]
pub async fn browser_filing(webview: View) -> Result<Option<Filing>, String> {
    refused(&webview)?;
    let app = webview.app_handle();
    let is_private = list_of(&app.state::<Browser>(), webview.label()).is_some();
    let is_there =
        !is_private && crate::own_sandbox::own(app).is_some_and(|own| own.making.is_none());
    let said = held()
        .as_ref()
        .and_then(|held| Some(held.said.as_ref()?.filing));
    Ok(said.filter(|_| is_there))
}

/// The page of that sandbox where filing is tried, turned on and told what the folders are for.
#[tauri::command]
pub async fn browser_filing_open(webview: View) -> Result<(), String> {
    refused(&webview)?;
    show(webview.app_handle(), webview.label(), None)
}

/// Puts download `id` in `folder` of that sandbox's workspace, or, by the name `downloads`, back in the person's own; the list says once it is.
#[tauri::command]
pub async fn browser_download_file(webview: View, id: u32, folder: String) -> Result<(), String> {
    refused(&webview)?;
    let app = webview.app_handle();
    let browser = app.state::<Browser>();
    if list_of(&browser, webview.label()).is_some() {
        return Err("Nothing goes to a sandbox from a private window.".into());
    }
    browser
        .downloads()
        .get(id, None)
        .filter(|one| one.state == State::Done)
        .ok_or("That download is not in the list any more.")?
        .to = Some(folder);
    save_soon(app);
    tell(app);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::Downloads;
    use super::*;

    #[test]
    fn the_sandbox_is_told_of_what_is_whole_and_in_the_folder_and_of_nothing_private() {
        let mut downloads = Downloads::load(PathBuf::from("/nowhere/downloads.json"));
        let mut begin = |file: &str, private: Option<&str>, state| {
            downloads.begin(
                file.into(),
                Some("a.test".into()),
                private.map(Into::into),
                7,
            );
            downloads.heard(Path::new(file), 1, None, state);
        };
        begin("/d/a.pdf", None, State::Done);
        begin("/d/secret.pdf", Some("browser-4"), State::Done);
        begin("/d/half.pdf", None, State::Going);
        begin("/other/b.pdf", None, State::Done);
        downloads.list.iter_mut().for_each(|one| {
            one.page = Some("Bills".into());
            one.to = Some("money".into());
        });
        let told = String::from_utf8(arrivals(&downloads.list, Path::new("/d"))).unwrap();
        assert_eq!(
            told,
            r#"{"files":[{"name":"a.pdf","at":7,"from":"a.test","page":"Bills","to":"money"}]}"#
        );
    }

    #[test]
    fn what_the_sandbox_says_is_of_one_by_its_name_and_when_it_began() {
        let note = r#"{"filing":"offer","files":[{"name":"a.pdf","at":7,"path":"money/a.pdf","to":"money"},{"name":"b.pdf","at":8,"suggested":"health","sure":true}]}"#;
        let filed: Filed = serde_json::from_str(note).unwrap();
        assert_eq!(filed.filing, Filing::Offer);
        let mut downloads = Downloads::load(PathBuf::from("/nowhere/downloads.json"));
        for (file, at) in [("/d/b.pdf", 8), ("/e/a.pdf", 7), ("/d/a.pdf", 9)] {
            downloads.begin(file.into(), None, None, at);
        }
        let said: Vec<_> = downloads
            .list
            .iter()
            .map(|one| (one.at, filed.path(one), filed.suggested(one)))
            .collect();
        let (money, health) = (Some("money/a.pdf".into()), Some("health".into()));
        assert_eq!(said, [(9, None, None), (7, money, None), (8, None, health)]);
    }

    #[test]
    fn a_page_of_the_sandbox_is_named_as_an_address_is() {
        assert_eq!(
            page_on("abc", Some("money/Rent & co (1).pdf")),
            "/s/abc/workspace/money/Rent%20%26%20co%20%281%29.pdf"
        );
        assert_eq!(page_on("abc", None), "/s/abc/workspace?show=downloads");
        assert_eq!(
            install_on("abc", "pc:7/Kiln & co (1).exe"),
            "/s/abc/workspace?show=downloads&install=pc%3A7%2FKiln%20%26%20co%20%281%29.exe"
        );
    }

    #[test]
    fn an_installer_is_known_to_the_sandbox_by_where_it_has_it() {
        let folder = Path::new("/d");
        let said: Filed = serde_json::from_str(
            r#"{"filing":"on","files":[{"name":"a.exe","at":7,"path":"tools/a.exe"}]}"#,
        )
        .unwrap();
        let mut downloads = Downloads::load(PathBuf::from("/nowhere/downloads.json"));
        let mut one = |file: &str, private: Option<&str>| {
            downloads.begin(file.into(), None, private.map(Into::into), 7);
            downloads.list[0].clone()
        };
        let here = one("/d/a.exe", None);
        let known = |one: &Download, is_here| called(one, folder, &said, is_here);
        assert_eq!(known(&here, true).as_deref(), Some("pc:7/a.exe"));
        assert_eq!(known(&here, false).as_deref(), Some("tools/a.exe"));
        // Outside the folder, a private window's, and one that is nowhere any more.
        assert_eq!(known(&one("/other/a.exe", None), true), None);
        assert_eq!(known(&one("/d/b.exe", Some("browser-4")), true), None);
        assert_eq!(known(&one("/d/c.exe", None), false), None);
    }
}
