//! SCANNERS (2027-01-01): `ic os scanners`, shaped as the contract's intentic-os-scanners.ts: what is plugged in and on
//! the network, what one of them can do, and what it reads as pictures.
//!
//! THE PAGES lie on a table of the app's ([`TABLE`]), as files in its cache, until they are saved together as one PDF or as
//! pictures, or thrown away. They are there still when System settings is closed and opened again, and gone with the app.
//! A scan puts one behind another, so a lease is scanned sheet by sheet from the glass, or a stack at a time.
//!
//! Every page that shows the table hears of it as it is now ([`TABLE_EVENT`]), and gets a page's picture by its number.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use super::looking::Looking;
use super::printers::{is_address, is_paper, Connection, Login, Paper, EXIT_SIGN_IN};
use super::talk::Talk;
use super::{answer, call, change, intentic_os, made, off_thread, owned, Answer, NOT_OS};
use crate::os::{self, Image};

/// As the contract spells them, but for what is asked for as it changes.
const LOOK_ARGS: [&str; 5] = ["os", "scanners", "look", "--follow", "--json"];

/// A driver for an older one tries each way it may be told.
const SHOW_LIMIT: Duration = Duration::from_secs(90);
/// A stack of pages as one PDF, on a slow disk.
const SAVE_LIMIT: Duration = Duration::from_secs(120);

/// What every page that shows the table hears.
const TABLE_EVENT: &str = "desktop://os-scanned";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Nearby {
    pub address: String,
    pub name: String,
    pub connection: Connection,
}

/// A line of `ic os scanners look --follow --json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NearbyScanners {
    pub scanners: Vec<Nearby>,
}

impl Answer for NearbyScanners {
    fn valid(&self) -> bool {
        self.scanners
            .iter()
            .all(|scanner| is_address(&scanner.address))
    }
}

/// Where a scanner takes paper from: its glass, its feeder, or its feeder with both sides read.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Source {
    Glass,
    Feeder,
    BothSides,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bed {
    pub id: Source,
    pub color: bool,
    pub gray: bool,
    pub dpis: Vec<u16>,
    pub papers: Vec<Paper>,
}

/// `ic os scanners show <address> --json`: what it can do. `source` is where it takes paper from when nobody says.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Scanner {
    pub address: String,
    pub name: String,
    pub source: Source,
    pub sources: Vec<Bed>,
}

impl Answer for Scanner {
    fn valid(&self) -> bool {
        is_address(&self.address)
            && self.sources.iter().any(|bed| bed.id == self.source)
            && self.sources.iter().all(|bed| {
                !bed.dpis.is_empty()
                    && !bed.papers.is_empty()
                    && bed
                        .papers
                        .iter()
                        .all(|paper| paper.width > 0.0 && paper.height > 0.0)
            })
    }
}

/// Why there are no pages, or no more of them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Problem {
    NoPaper,
    Jam,
    Open,
    Busy,
    Away,
    Stopped,
    SignIn,
    #[serde(other)]
    Other,
}

/// A page as it came: a JPEG, `width` by `height` dots.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Came {
    file: PathBuf,
    width: u32,
    height: u32,
    dpi: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Done {
    pages: u32,
    files: Vec<PathBuf>,
    problem: Option<Problem>,
}

/// A line of `ic os scanners scan --json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Scanned {
    Page(Came),
    Done(Done),
}

impl Answer for Scanned {
    fn valid(&self) -> bool {
        match self {
            Scanned::Page(page) => page.width > 0 && page.height > 0 && page.dpi > 0,
            Scanned::Done(_) => true,
        }
    }
}

/// `ic os scanners save --json`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
struct Saved {
    files: Vec<PathBuf>,
}

impl Answer for Saved {
    fn valid(&self) -> bool {
        !self.files.is_empty()
    }
}

/// How paper becomes a picture; what is left out is the scanner's own way.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ScanOptions {
    pub source: Option<Source>,
    pub color: Option<bool>,
    pub dpi: Option<u16>,
    pub paper: Option<String>,
}

/// How the pages are kept.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Pdf,
    /// A picture of each.
    Pictures,
}

fn with_login(mut args: Vec<String>, login: Option<&Login>) -> Result<Vec<String>, String> {
    if let Some(login) = login {
        args.extend(login.args()?);
    }
    args.push("--json".into());
    Ok(args)
}

fn show_args(address: &str, login: Option<&Login>) -> Result<Vec<String>, String> {
    if !is_address(address) {
        return Err(format!("{address:?} is not a scanner's address"));
    }
    with_login(owned(&["os", "scanners", "show", address]), login)
}

/// Every page goes into `folder` as it comes. Pure.
fn scan_args(
    address: &str,
    folder: &Path,
    options: &ScanOptions,
    login: Option<&Login>,
) -> Result<Vec<String>, String> {
    if !is_address(address) {
        return Err(format!("{address:?} is not a scanner's address"));
    }
    let mut args = owned(&["os", "scanners", "scan", address]);
    args.push(format!("--into={}", folder.display()));
    if let Some(source) = options.source {
        let word = match source {
            Source::Glass => "glass",
            Source::Feeder => "feeder",
            Source::BothSides => "both-sides",
        };
        args.extend(["--source".into(), word.into()]);
    }
    if let Some(color) = options.color {
        args.extend(["--color".into(), if color { "on" } else { "off" }.into()]);
    }
    if let Some(dpi) = options.dpi {
        if !(50..=1200).contains(&dpi) {
            return Err(format!("{dpi} is not a resolution from 50 to 1200"));
        }
        args.extend(["--dpi".into(), dpi.to_string()]);
    }
    if let Some(paper) = &options.paper {
        if !is_paper(paper) {
            return Err(format!("{paper:?} is not a paper's id"));
        }
        args.extend(["--paper".into(), paper.clone()]);
    }
    with_login(args, login)
}

/// What the file is called in `folder`, by the words a page gives it: a name, never a path. Pure.
fn file_for(folder: &Path, name: &str, kind: Kind) -> Result<PathBuf, String> {
    let odd = |letter: char| letter.is_control() || matches!(letter, '/' | '\\');
    if !(1..=120).contains(&name.chars().count()) || name.starts_with('.') || name.contains(odd) {
        return Err(format!("{name:?} is not a name for a file"));
    }
    let extension = match kind {
        Kind::Pdf => "pdf",
        Kind::Pictures => "jpg",
    };
    Ok(folder.join(format!("{name}.{extension}")))
}

fn save_args(pages: &[PathBuf], to: &Path) -> Vec<String> {
    let mut args = owned(&["os", "scanners", "save"]);
    args.extend(pages.iter().map(|page| page.display().to_string()));
    args.extend([format!("--to={}", to.display()), "--json".into()]);
    args
}

/* THE TABLE. */

struct Page {
    /// Never another's, for as long as the app runs: a file's name may come again.
    id: u32,
    file: PathBuf,
    width: u32,
    height: u32,
    dpi: u32,
}

struct Table {
    last: u32,
    pages: Vec<Page>,
    /// The scan under way, by its number; 0 while it is being started.
    scanning: Option<u32>,
    /// What the pages were saved as: the next scan is the first page of something else.
    saved: Vec<PathBuf>,
}

static TABLE: Mutex<Table> = Mutex::new(Table::new());

fn table() -> MutexGuard<'static, Table> {
    TABLE.lock().unwrap_or_else(PoisonError::into_inner)
}

/// A page on the table, as a page of the app's is told it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OnTable {
    id: u32,
    width: u32,
    height: u32,
    dpi: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableNow {
    pages: Vec<OnTable>,
    scanning: bool,
    /// The files' names, where the pages were saved.
    saved: Vec<String>,
}

impl Table {
    const fn new() -> Table {
        Table {
            last: 0,
            pages: Vec::new(),
            scanning: None,
            saved: Vec::new(),
        }
    }

    fn now(&self) -> TableNow {
        TableNow {
            pages: self
                .pages
                .iter()
                .map(|page| OnTable {
                    id: page.id,
                    width: page.width,
                    height: page.height,
                    dpi: page.dpi,
                })
                .collect(),
            scanning: self.scanning.is_some(),
            saved: self
                .saved
                .iter()
                .filter_map(|file| Some(file.file_name()?.to_string_lossy().into_owned()))
                .collect(),
        }
    }

    fn put(&mut self, came: Came) {
        self.last += 1;
        self.pages.push(Page {
            id: self.last,
            file: came.file,
            width: came.width,
            height: came.height,
            dpi: came.dpi,
        });
    }

    /// Throws away the pages `gone` picks, files and all.
    fn throw(&mut self, gone: impl Fn(&Page) -> bool) {
        self.pages.retain(|page| {
            let goes = gone(page);
            if goes {
                let _ = std::fs::remove_file(&page.file);
            }
            !goes
        });
        if self.pages.is_empty() {
            self.saved.clear();
        }
    }
}

fn tell(app: &AppHandle) {
    let now = table().now();
    let _ = app.emit(TABLE_EVENT, now);
}

fn folder_of(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_cache_dir()
        .map(|cache| cache.join("scans"))
        .map_err(|error| error.to_string())
}

/// What an app that ended with pages on its table left behind is nobody's any more.
pub fn start(app: &AppHandle) {
    if let Ok(folder) = folder_of(app) {
        let _ = std::fs::remove_dir_all(folder);
    }
}

/// The folder for the pages, which only this person can read.
fn room(folder: &Path) -> std::io::Result<()> {
    let mut make = std::fs::DirBuilder::new();
    make.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt as _;
        make.mode(0o700);
    }
    make.create(folder)
}

/// How a scan ended: the problem that ended it, if any, and ic's own words for one that has no name.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanEnd {
    problem: Option<Problem>,
    reason: Option<String>,
}

/// Runs one, each page on `table` as it comes. BLOCKING.
fn scan(
    command: Command,
    login: Option<&Login>,
    on: &Mutex<Table>,
    tell: impl Fn(),
) -> Result<ScanEnd, String> {
    let held = || on.lock().unwrap_or_else(PoisonError::into_inner);
    {
        let mut table = held();
        if table.scanning.is_some() {
            return Ok(ScanEnd {
                problem: Some(Problem::Busy),
                reason: None,
            });
        }
        table.scanning = Some(0);
        if !table.saved.is_empty() {
            table.throw(|_| true);
        }
    }
    tell();
    let ended = Talk::start(command).map(|(mut talk, lines)| {
        held().scanning = Some(talk.number());
        if let (Some(login), Some(hand)) = (login, &mut talk.hand) {
            // One that has ended already says why itself.
            let _ = std::io::Write::write_all(hand, &login.line());
        }
        drop(talk.hand.take());
        let mut problem = None;
        for line in lines {
            match answer::<Scanned>(&line) {
                Some(Scanned::Page(page)) => {
                    held().put(page);
                    tell();
                }
                Some(Scanned::Done(done)) => problem = done.problem,
                None => {}
            }
        }
        // Its number may be another's once it has been waited for.
        held().scanning = Some(0);
        (problem, talk.ended("ic os scanners scan"))
    });
    held().scanning = None;
    tell();
    let (problem, ended) = ended?;
    let problem = match ended.code {
        Some(0) => problem,
        Some(super::EXIT_NOT_OS) => return Err(NOT_OS.into()),
        Some(EXIT_SIGN_IN) => Some(Problem::SignIn),
        _ => Some(problem.unwrap_or(Problem::Other)),
    };
    Ok(ScanEnd {
        problem,
        reason: (problem == Some(Problem::Other)).then_some(ended.why),
    })
}

/* WHAT A PAGE ASKS. */

/// What is near, as a page is told it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Near {
    /// Which list this is, for the page to ask for a later one.
    pub turn: u32,
    pub scanners: Option<Vec<Nearby>>,
    /// False once ic has looked for as long as it does: a person can look again.
    pub looking: bool,
}

static LOOKING: Looking<NearbyScanners> = Looking::new("ic os scanners look");

/// What is near: at once for a page that has no list yet, else when it is not the one of turn `seen` (looking.rs).
#[tauri::command]
pub async fn os_scanners_look(seen: Option<u32>) -> Result<Near, String> {
    intentic_os()?;
    let near =
        off_thread(move |image| LOOKING.ask(seen, || os::ic_os_command(image, &LOOK_ARGS))).await?;
    Ok(Near {
        turn: near.turn,
        scanners: near.list.map(|near| near.scanners),
        looking: near.looking,
    })
}

/// The person has looked enough.
#[tauri::command]
pub async fn os_scanners_look_end() -> Result<(), String> {
    LOOKING.stop();
    Ok(())
}

fn show(image: &Image, args: &[String], login: Option<&Login>) -> Result<Option<Scanner>, String> {
    let line = login.map(Login::line);
    let ran = call(image, args, line.as_deref(), SHOW_LIMIT)?;
    if ran.code == Some(EXIT_SIGN_IN) {
        return Ok(None);
    }
    answer(&made(ran, args)?.answer)
        .map(Some)
        .ok_or_else(|| "ic os scanners show said nothing this app can read".into())
}

/// What a scanner can do. None: it wants a name and a password, or refused these.
#[tauri::command]
pub async fn os_scanners_show(
    address: String,
    login: Option<Login>,
) -> Result<Option<Scanner>, String> {
    intentic_os()?;
    let args = show_args(&address, login.as_ref())?;
    off_thread(move |image| show(image, &args, login.as_ref())).await
}

/// Scans, each page onto the table as it comes, and answers once it is over.
#[tauri::command]
pub async fn os_scanners_scan(
    app: AppHandle,
    address: String,
    options: ScanOptions,
    login: Option<Login>,
) -> Result<ScanEnd, String> {
    intentic_os()?;
    let folder = folder_of(&app)?;
    let args = scan_args(&address, &folder, &options, login.as_ref())?;
    off_thread(move |image| {
        room(&folder).map_err(|error| format!("There is no folder for the pages: {error}"))?;
        let borrowed: Vec<&str> = args.iter().map(String::as_str).collect();
        let command = os::ic_os_command(image, &borrowed)?;
        scan(command, login.as_ref(), &TABLE, || tell(&app))
    })
    .await
}

/// Ends the scan under way: ic stops the scanner, and the pages before it stay.
#[tauri::command]
pub async fn os_scanners_stop() -> Result<(), String> {
    let number = table().scanning.filter(|number| *number != 0);
    let Some(number) = number else {
        return Ok(());
    };
    off_thread(move |_| {
        intentic_bounded::kill_tree(number, intentic_bounded::Signal::Term)
            .map(drop)
            .map_err(|error| format!("It could not be stopped: {error}"))
    })
    .await
}

#[tauri::command]
pub async fn os_scanners_table() -> Result<TableNow, String> {
    Ok(table().now())
}

/// A page's picture, as large as it came.
#[tauri::command]
pub async fn os_scanners_page(id: u32) -> Result<tauri::ipc::Response, String> {
    let file = table()
        .pages
        .iter()
        .find(|page| page.id == id)
        .map(|page| page.file.clone())
        .ok_or("That page is not there any more.")?;
    off_thread(move |_| std::fs::read(file).map_err(|error| error.to_string()))
        .await
        .map(tauri::ipc::Response::new)
}

/// Throws one page away, or all of them.
#[tauri::command]
pub async fn os_scanners_throw(app: AppHandle, id: Option<u32>) -> Result<(), String> {
    table().throw(|page| id.is_none_or(|id| page.id == id));
    tell(&app);
    Ok(())
}

/// Keeps every page among the person's downloads, as `name`, or as the next like it that is free.
#[tauri::command]
pub async fn os_scanners_save(app: AppHandle, name: String, kind: Kind) -> Result<(), String> {
    intentic_os()?;
    let downloads = app
        .path()
        .download_dir()
        .map_err(|error| error.to_string())?;
    let to = file_for(&downloads, &name, kind)?;
    let (ids, files): (Vec<u32>, Vec<PathBuf>) = table()
        .pages
        .iter()
        .map(|page| (page.id, page.file.clone()))
        .unzip();
    if files.is_empty() {
        return Err("There is no page to save.".into());
    }
    let saved = off_thread(move |image| {
        answer::<Saved>(&change(image, &save_args(&files, &to), SAVE_LIMIT)?.answer)
            .ok_or_else(|| "ic os scanners save said nothing this app can read".into())
    })
    .await?;
    {
        // A page that came meanwhile is in no file yet.
        let mut table = table();
        if table.pages.iter().map(|page| page.id).eq(ids) {
            table.saved = saved.files;
        }
    }
    tell(&app);
    Ok(())
}

/// Opens what was saved, in the browser, which the settings would stand over.
#[tauri::command]
pub async fn os_scanners_open(app: AppHandle) -> Result<(), String> {
    let file = table()
        .saved
        .first()
        .cloned()
        .ok_or("Nothing was saved yet.")?;
    crate::browser::downloads::open(&app, file);
    crate::windows::system_settings::leave(&app);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every example of the contract's golden, read and said again.
    #[test]
    fn what_ic_says_is_what_the_page_is_told() {
        let golden: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../../_shared/sandbox-contract/golden/intentic-os.json"
        ))
        .unwrap();
        for example in golden["nearbyScanners"].as_array().unwrap() {
            let read: NearbyScanners = answer(&example.to_string()).unwrap();
            assert_eq!(&serde_json::to_value(read).unwrap(), example);
        }
        for example in golden["scanned"].as_array().unwrap() {
            let read: Scanned = answer(&example.to_string()).unwrap();
            assert_eq!(&serde_json::to_value(read).unwrap(), example);
        }
        for example in golden["scanner"].as_array().unwrap() {
            let read: Scanner = answer(&example.to_string()).unwrap();
            assert_eq!(read.source, Source::Feeder);
            let again = serde_json::to_value(&read).unwrap();
            assert_eq!(again["sources"][1]["id"], "feeder");
            assert_eq!(
                again["sources"][0]["papers"][0]["id"],
                example["sources"][0]["papers"][0]["id"]
            );
        }
        // A trouble a newer ic knows.
        assert_eq!(
            serde_json::from_str::<Problem>(r#""lamp""#).unwrap(),
            Problem::Other
        );
    }

    #[test]
    fn each_is_asked_as_the_contract_spells_it() {
        let login: Login =
            serde_json::from_value(serde_json::json!({ "user": "ann", "password": "hunter22" }))
                .unwrap();
        assert_eq!(
            show_args("sane:genesys:libusb:001:004", Some(&login))
                .unwrap()
                .join(" "),
            "os scanners show sane:genesys:libusb:001:004 --user=ann --password-stdin --json"
        );
        let asked = |options: serde_json::Value| {
            let options = serde_json::from_value(options).unwrap();
            scan_args("desk", Path::new("/tmp/a"), &options, None).map(|args| args.join(" "))
        };
        assert_eq!(
            asked(serde_json::json!({})).as_deref(),
            Ok("os scanners scan desk --into=/tmp/a --json")
        );
        assert_eq!(
            asked(serde_json::json!({
                "source": "both-sides", "color": false, "dpi": 600, "paper": "iso_a4_210x297mm"
            }))
            .as_deref(),
            Ok("os scanners scan desk --into=/tmp/a --source both-sides --color off --dpi 600 --paper iso_a4_210x297mm --json")
        );
        for odd in [
            serde_json::json!({ "dpi": 5 }),
            serde_json::json!({ "paper": "--all" }),
        ] {
            assert!(asked(odd.clone()).is_err(), "{odd}");
        }
        assert!(show_args("--json", None).is_err());
        assert!(scan_args("", Path::new("/"), &ScanOptions::default(), None).is_err());
    }

    #[test]
    fn a_file_is_named_and_never_placed_by_the_page() {
        let named = |name: &str, kind| file_for(Path::new("/home/a"), name, kind);
        assert_eq!(
            named("Scan 1 Jan 2027, 14.30", Kind::Pdf),
            Ok("/home/a/Scan 1 Jan 2027, 14.30.pdf".into())
        );
        assert_eq!(named("Skan", Kind::Pictures), Ok("/home/a/Skan.jpg".into()));
        for odd in [
            "",
            "../a",
            "a/b",
            "a\\b",
            ".bashrc",
            "a\nb",
            &"a".repeat(121),
        ] {
            assert!(named(odd, Kind::Pdf).is_err(), "{odd:?}");
        }
        assert_eq!(
            save_args(
                &["/c/2.jpg".into(), "/c/1.jpg".into()],
                Path::new("/d/S.pdf")
            )
            .join(" "),
            "os scanners save /c/2.jpg /c/1.jpg --to=/d/S.pdf --json"
        );
    }

    #[cfg(unix)]
    fn sh(script: &str) -> Command {
        let mut command = Command::new("sh");
        command.args(["-c", script]);
        command
    }

    #[cfg(unix)]
    const PAGE: &str = r#"{"page":{"file":"/nowhere/1.jpg","width":2480,"height":3508,"dpi":300}}"#;

    #[cfg(unix)]
    #[test]
    fn pages_pile_up_on_the_table_until_they_are_saved() {
        let on = Mutex::new(Table::new());
        let told = std::cell::Cell::new(0);
        let run = |script: &str, login: Option<&Login>| {
            scan(sh(script), login, &on, || told.set(told.get() + 1))
        };
        let fine = ScanEnd {
            problem: None,
            reason: None,
        };
        let done = r#"{"done":{"pages":2,"files":[],"problem":null}}"#;
        let two = format!("echo '{PAGE}'; echo note >&2; echo '{PAGE}'; echo '{done}'");
        assert_eq!(run(&two, None), Ok(fine.clone()));
        // As it began, with each page, and as it ended.
        assert_eq!(told.get(), 4);
        let now = on.lock().unwrap().now();
        assert_eq!((now.pages.len(), now.scanning), (2, false));
        assert_eq!((now.pages[0].id, now.pages[1].id), (1, 2));

        assert_eq!(run(&two, None), Ok(fine.clone()));
        on.lock().unwrap().throw(|page| page.id == 2);
        assert_eq!(on.lock().unwrap().now().pages.len(), 3);
        // What was saved is done with: the next one begins anew.
        on.lock().unwrap().saved = vec!["/home/a/Downloads/Scan.pdf".into()];
        assert_eq!(on.lock().unwrap().now().saved, ["Scan.pdf"]);
        assert_eq!(run(&two, None), Ok(fine));
        let now = on.lock().unwrap().now();
        assert_eq!((now.pages.len(), now.saved.len()), (2, 0));
        assert_eq!(now.pages[0].id, 5);
    }

    #[cfg(unix)]
    #[test]
    fn what_ended_a_scan_is_said_and_the_password_goes_on_stdin() {
        let on = Mutex::new(Table::new());
        let login: Login =
            serde_json::from_value(serde_json::json!({ "user": "ann", "password": "hunter22" }))
                .unwrap();
        let run = |script: &str| scan(sh(script), Some(&login), &on, || {});
        let jam = format!("read word; [ \"$word\" = hunter22 ] && echo '{PAGE}'; echo '{{\"done\":{{\"pages\":1,\"files\":[],\"problem\":\"jam\"}}}}'; echo 'warning: Paper is stuck.' >&2");
        assert_eq!(
            run(&jam),
            Ok(ScanEnd {
                problem: Some(Problem::Jam),
                reason: None
            })
        );
        assert_eq!(on.lock().unwrap().pages.len(), 1);
        assert_eq!(
            run("echo 'error: It wants a name.' >&2; exit 9"),
            Ok(ScanEnd {
                problem: Some(Problem::SignIn),
                reason: None
            })
        );
        assert_eq!(
            run("echo 'error: The lamp is broken.' >&2; exit 1"),
            Ok(ScanEnd {
                problem: Some(Problem::Other),
                reason: Some("The lamp is broken.".into())
            })
        );
        on.lock().unwrap().scanning = Some(7);
        assert_eq!(
            run("exit 0").map(|end| end.problem),
            Ok(Some(Problem::Busy))
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_page_thrown_away_takes_its_file_with_it() {
        let folder = std::env::temp_dir().join(format!("intentic-scans-{}", uuid::Uuid::new_v4()));
        room(&folder).unwrap();
        use std::os::unix::fs::PermissionsExt as _;
        let mode = std::fs::metadata(&folder).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o700);
        let file = folder.join("1.jpg");
        std::fs::write(&file, "x").unwrap();
        let mut table = Table::new();
        table.put(Came {
            file: file.clone(),
            width: 1,
            height: 1,
            dpi: 300,
        });
        table.saved = vec!["a.pdf".into()];
        table.throw(|_| true);
        assert!(!file.exists() && table.now().saved.is_empty());
        std::fs::remove_dir_all(folder).unwrap();
    }
}
