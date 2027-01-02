//! PRINTERS (2026-12-31): `ic os printers`, shaped as the contract's intentic-os-printers.ts: the ones added on this
//! computer, what else is on the network and plugged in, and what goes on paper. One plugged in over USB is added by itself.
//!
//! LOOKING asks the whole network and takes the seconds it is given: [`os_printers_look`] is one look, and the page looks
//! again while a person has the list open (src/device/intenticOs/printers.ts).
//!
//! A TEST PAGE is a picture the page draws, in the reader's language and letters: it is a file here for as long as ic takes
//! it in ([`os_printers_test_page`]).

use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::time::Duration;

use base64::Engine as _;
use serde::{Deserialize, Serialize};

use super::{
    answer, call, change, intentic_os, made, not_here, off_thread, owned, percent, said_as, Answer,
    CHANGE_LIMIT, READ_LIMIT,
};
use crate::os::{self, Image};

const STATUS_ARGS: [&str; 4] = ["os", "printers", "status", "--json"];

/// ic could not make sense of the line. For the status, which is always asked the same, this is an ic from before printers.
const EXIT_MISTAKE: i32 = 2;

/// A printer or a scanner wants a name and a password, or refused the ones it got.
pub(super) const EXIT_SIGN_IN: i32 = 9;

/// One look: as the contract bounds it (`icOsPrintersLookArgs`).
const MOST_SECONDS: u8 = 60;
/// What a look takes beside the seconds it was given.
const LOOK_SLACK: Duration = Duration::from_secs(20);
/// Adding one asks it what it can do, and goes through every driver there is where it needs one.
const ADD_LIMIT: Duration = Duration::from_secs(120);
/// ic answers once it has the whole file, and it may be a long one.
const PRINT_LIMIT: Duration = Duration::from_secs(120);

/// A test page is a drawing in few colours; anything past this is none.
const TEST_PAGE_MOST: usize = 8 * 1024 * 1024;
const PNG: &[u8] = b"\x89PNG\r\n\x1a\n";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Connection {
    Usb,
    Network,
}

/// `Away` is off, unplugged or out of reach; `Stopped` waits for a person, as its problems say.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum State {
    Ready,
    Printing,
    Stopped,
    Away,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Problem {
    /// It wants a name and a password, and what was sent is kept until it has them.
    SignIn,
    NoPaper,
    Jam,
    InkLow,
    InkOut,
    Open,
    #[serde(other)]
    Other,
}

/// A size of paper, in millimetres.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Paper {
    pub id: String,
    pub name: String,
    pub width: f64,
    pub height: f64,
}

/// Ink or toner; no percentage where the printer only says that there is some.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Supply {
    pub name: String,
    pub color: Option<String>,
    pub percent: Option<u8>,
}

/// Why a job never will be on paper: its file needs a password, or is damaged or of a kind nothing here reads.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Failure {
    Password,
    #[serde(other)]
    Other,
}

/// Something sent to a printer that is not on paper yet, and when, in milliseconds since 1970. One that failed holds up
/// nobody else's pages, and is kept until it is cancelled, a day at most.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub id: u32,
    pub name: String,
    pub printing: bool,
    pub failed: Option<Failure>,
    pub at: u64,
}

/// Who a printer prints for; nobody's name where it prints for anybody.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignedIn {
    pub user: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Printer {
    pub id: String,
    pub name: String,
    pub connection: Connection,
    pub state: State,
    pub problems: Vec<Problem>,
    /// Where a page goes when nobody names a printer.
    pub preferred: bool,
    pub color: bool,
    pub two_sided: bool,
    /// None for one that cannot ask, such as one on a cable.
    pub sign_in: Option<SignedIn>,
    /// The paper it has by itself first.
    pub papers: Vec<Paper>,
    pub supplies: Vec<Supply>,
    pub jobs: Vec<Job>,
}

/// `ic os printers status --json`: the ones added here, the preferred one first.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Printers {
    pub printers: Vec<Printer>,
}

impl Answer for Printers {
    fn valid(&self) -> bool {
        self.printers.iter().all(|printer| {
            is_printer_id(&printer.id)
                && printer
                    .papers
                    .iter()
                    .all(|paper| paper.width > 0.0 && paper.height > 0.0)
                && printer
                    .supplies
                    .iter()
                    .all(|supply| supply.percent.is_none_or(percent))
        })
    }
}

/// How a printer would print: it needs no driver, this system has one, or neither.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Works {
    Itself,
    Driver,
    No,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Nearby {
    pub address: String,
    pub name: String,
    pub connection: Connection,
    pub works: Works,
    /// It says that it wants a name and a password.
    pub sign_in: bool,
    pub added: bool,
}

/// `ic os printers look --json`: what is on the network and plugged in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NearbyPrinters {
    pub printers: Vec<Nearby>,
}

impl Answer for NearbyPrinters {
    fn valid(&self) -> bool {
        self.printers
            .iter()
            .all(|printer| is_address(&printer.address))
    }
}

/// `ic os printers print --json`: what it became, for a cancel.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Printed {
    pub job: u32,
    pub printer: String,
}

impl Answer for Printed {
    fn valid(&self) -> bool {
        self.job > 0 && is_printer_id(&self.printer)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Sides {
    One,
    /// Turned like a book's page.
    Long,
    /// Turned like a calendar's.
    Short,
}

/// A name and a password for a printer or a scanner. The password goes on ic's stdin, never on its command line.
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Login {
    user: String,
    password: String,
}

impl Login {
    /// What makes ic ask for the password, and the line it reads it from.
    pub(super) fn args(&self) -> Result<[String; 2], String> {
        let plain = |text: &str, most: usize| {
            (1..=most).contains(&text.encode_utf16().count()) && !text.contains(char::is_control)
        };
        if !plain(&self.user, 120) || self.user.contains(':') {
            return Err("A name to sign in with has from 1 to 120 letters, and no colon.".into());
        }
        if !plain(&self.password, 512) {
            return Err("A password is one line of at most 512 letters.".into());
        }
        Ok([format!("--user={}", self.user), "--password-stdin".into()])
    }

    pub(super) fn line(&self) -> Vec<u8> {
        format!("{}\n", self.password).into_bytes()
    }
}

/// How a file goes on paper; what is left out is the printer's own way.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PrintOptions {
    pub printer: Option<String>,
    pub copies: Option<u16>,
    pub pages: Option<String>,
    pub color: Option<bool>,
    pub sides: Option<Sides>,
    pub paper: Option<String>,
    pub title: Option<String>,
}

/// What a printer is called by here (`brother-hl-l2350dw`). Pure.
fn is_printer_id(text: &str) -> bool {
    super::is_name(text, "-", 62) && !text.contains(|letter: char| letter.is_ascii_uppercase())
}

/// One from a look, or a host or an address a person typed: no spaces, and nothing that reads as a flag. Pure.
pub(super) fn is_address(text: &str) -> bool {
    (1..=1024).contains(&text.encode_utf16().count())
        && !text.starts_with('-')
        && !text.contains(|letter: char| letter.is_whitespace() || letter == '\0')
}

/// `1-3,5`: numbers from one of at most six digits, alone or two with a hyphen between. Pure.
fn is_pages(text: &str) -> bool {
    let number = |text: &str| {
        (1..=6).contains(&text.len())
            && !text.starts_with('0')
            && text.bytes().all(|byte| byte.is_ascii_digit())
    };
    text.split(',').all(|part| match part.split_once('-') {
        Some((from, to)) => number(from) && number(to),
        None => number(part),
    })
}

/// A paper's id, as a printer's `papers` names it (`iso_a4_210x297mm`). Pure.
pub(super) fn is_paper(text: &str) -> bool {
    (1..=127).contains(&text.len())
        && text.starts_with(|first: char| first.is_ascii_lowercase())
        && text.bytes().all(|byte| {
            byte.is_ascii_lowercase() || byte.is_ascii_digit() || matches!(byte, b'_' | b'.' | b'-')
        })
}

fn printer_args(verb: &str, id: &str) -> Result<Vec<String>, String> {
    if !is_printer_id(id) {
        return Err(format!("{id:?} is not a printer here"));
    }
    Ok(owned(&["os", "printers", verb, id]))
}

fn look_args(seconds: u8) -> Result<Vec<String>, String> {
    if !(1..=MOST_SECONDS).contains(&seconds) {
        return Err(format!(
            "a look takes from 1 to {MOST_SECONDS} seconds, not {seconds}"
        ));
    }
    Ok(owned(&[
        "os",
        "printers",
        "look",
        "--seconds",
        &seconds.to_string(),
        "--json",
    ]))
}

fn add_args(address: &str, login: Option<&Login>) -> Result<Vec<String>, String> {
    if !is_address(address) {
        return Err(format!("{address:?} is not a printer's address"));
    }
    let mut args = owned(&["os", "printers", "add", address]);
    if let Some(login) = login {
        args.extend(login.args()?);
    }
    args.push("--json".into());
    Ok(args)
}

fn sign_in_args(id: &str, login: &Login) -> Result<Vec<String>, String> {
    let mut args = printer_args("sign-in", id)?;
    args.extend(login.args()?);
    args.push("--json".into());
    Ok(args)
}

/// As the contract spells it (`icOsPrintersPrintArgs`). Pure.
fn print_args(file: &str, options: &PrintOptions) -> Result<Vec<String>, String> {
    if !Path::new(file).is_absolute() || file.contains('\0') {
        return Err(format!("{file:?} is not a file to print"));
    }
    let mut args = owned(&["os", "printers", "print", "--json"]);
    if let Some(printer) = &options.printer {
        if !is_printer_id(printer) {
            return Err(format!("{printer:?} is not a printer here"));
        }
        args.extend(["--printer".into(), printer.clone()]);
    }
    if let Some(copies) = options.copies {
        if !(1..=999).contains(&copies) {
            return Err(format!("{copies} is not a number of copies from 1 to 999"));
        }
        args.extend(["--copies".into(), copies.to_string()]);
    }
    if let Some(pages) = &options.pages {
        if !is_pages(pages) {
            return Err(format!("{pages:?} is not pages like 1-3,5"));
        }
        args.extend(["--pages".into(), pages.clone()]);
    }
    if let Some(color) = options.color {
        args.extend(["--color".into(), if color { "on" } else { "off" }.into()]);
    }
    if let Some(sides) = options.sides {
        let word = match sides {
            Sides::One => "one",
            Sides::Long => "long",
            Sides::Short => "short",
        };
        args.extend(["--sides".into(), word.into()]);
    }
    if let Some(paper) = &options.paper {
        if !is_paper(paper) {
            return Err(format!("{paper:?} is not a paper's id"));
        }
        args.extend(["--paper".into(), paper.clone()]);
    }
    if let Some(title) = &options.title {
        if !(1..=255).contains(&title.encode_utf16().count()) || title.contains('\0') {
            return Err("a title has from 1 to 255 letters".into());
        }
        args.push(format!("--title={title}"));
    }
    args.extend(["--".into(), file.into()]);
    Ok(args)
}

/// None on a computer that is not Intentic OS, on an edition without printers and with an ic from before them.
fn status(image: &Image) -> Result<Option<Printers>, String> {
    let ran = call(image, &STATUS_ARGS, None, READ_LIMIT)?;
    if not_here(ran.code, true) || ran.code == Some(EXIT_MISTAKE) {
        return Ok(None);
    }
    let what = said_as(&STATUS_ARGS);
    if !ran.success() {
        return Err(ran.why(&what));
    }
    answer(&ran.answer)
        .map(Some)
        .ok_or_else(|| format!("{what} said nothing this app can read"))
}

/// `ic os printers status --json`. Null where there is no such setting ([`status`]).
#[tauri::command]
pub async fn os_printers_status() -> Result<Option<Printers>, String> {
    if !os::is_intentic_os() {
        return Ok(None);
    }
    off_thread(status).await
}

/// `ic os printers look --seconds <1-60> --json`: what answered in that time.
#[tauri::command]
pub async fn os_printers_look(seconds: u8) -> Result<NearbyPrinters, String> {
    intentic_os()?;
    let args = look_args(seconds)?;
    let limit = Duration::from_secs(seconds.into()) + LOOK_SLACK;
    off_thread(move |image| {
        answer(&change(image, &args, limit)?.answer)
            .ok_or_else(|| "ic os printers look said nothing this app can read".into())
    })
    .await
}

/// Whether the printer let it in. False: it wants a name and a password, or refused these.
fn let_in(image: &Image, args: &[String], login: Option<&Login>) -> Result<bool, String> {
    let line = login.map(Login::line);
    let ran = call(image, args, line.as_deref(), ADD_LIMIT)?;
    if ran.code == Some(EXIT_SIGN_IN) {
        return Ok(false);
    }
    made(ran, args).map(|_| true)
}

/// `ic os printers add <address>`, and [`let_in`].
#[tauri::command]
pub async fn os_printers_add(address: String, login: Option<Login>) -> Result<bool, String> {
    intentic_os()?;
    let args = add_args(&address, login.as_ref())?;
    off_thread(move |image| let_in(image, &args, login.as_ref())).await
}

/// `ic os printers sign-in <id>`, and [`let_in`]: what was kept for want of it goes on paper.
#[tauri::command]
pub async fn os_printers_sign_in(id: String, login: Login) -> Result<bool, String> {
    intentic_os()?;
    let args = sign_in_args(&id, &login)?;
    off_thread(move |image| let_in(image, &args, Some(&login))).await
}

async fn change_printer(verb: &str, id: &str) -> Result<(), String> {
    intentic_os()?;
    let args = printer_args(verb, id)?;
    off_thread(move |image| change(image, &args, CHANGE_LIMIT).map(drop)).await
}

/// `ic os printers remove <id>`: ic refuses one that is plugged in, which would be added again at once.
#[tauri::command]
pub async fn os_printers_remove(id: String) -> Result<(), String> {
    change_printer("remove", &id).await
}

#[tauri::command]
pub async fn os_printers_prefer(id: String) -> Result<(), String> {
    change_printer("prefer", &id).await
}

/// `ic os printers cancel <job>`.
#[tauri::command]
pub async fn os_printers_cancel(job: u32) -> Result<(), String> {
    intentic_os()?;
    let args = owned(&["os", "printers", "cancel", &job.to_string()]);
    off_thread(move |image| change(image, &args, CHANGE_LIMIT).map(drop)).await
}

/// `ic os printers print … -- <file>`: a PDF, a picture or plain text of this computer's, by its whole path, which may go
/// once this has answered. No command: it would print whatever a page names, so a page prints through one that makes the
/// file itself.
pub async fn os_printers_print(file: String, options: PrintOptions) -> Result<Printed, String> {
    intentic_os()?;
    let args = print_args(&file, &options)?;
    off_thread(move |image| {
        answer(&change(image, &args, PRINT_LIMIT)?.answer)
            .ok_or_else(|| "ic os printers print said nothing this app can read".into())
    })
    .await
}

/// The PNG in what a page drew. Pure.
fn picture(page: &str) -> Result<Vec<u8>, String> {
    if page.len() > TEST_PAGE_MOST / 3 * 4 {
        return Err("The test page is too big.".into());
    }
    base64::engine::general_purpose::STANDARD
        .decode(page)
        .ok()
        .filter(|bytes| bytes.starts_with(PNG))
        .ok_or_else(|| "The test page is not a picture.".into())
}

/// A file only this person can read, gone with the value.
struct Kept(PathBuf);

impl Kept {
    fn new(folder: &Path, bytes: &[u8]) -> std::io::Result<Kept> {
        let kept = Kept(folder.join(format!("intentic-test-page-{}.png", uuid::Uuid::new_v4())));
        let mut open = std::fs::OpenOptions::new();
        open.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt as _;
            open.mode(0o600);
        }
        open.open(&kept.0)?.write_all(bytes)?;
        Ok(kept)
    }
}

impl Drop for Kept {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// Prints the test page a page of the app's own drew: `page` is a PNG in base64.
#[tauri::command]
pub async fn os_printers_test_page(page: String, options: PrintOptions) -> Result<Printed, String> {
    intentic_os()?;
    let bytes = picture(&page)?;
    let kept = off_thread(move |_| {
        let folder =
            std::env::var_os("XDG_RUNTIME_DIR").map_or_else(std::env::temp_dir, PathBuf::from);
        Kept::new(&folder, &bytes)
            .map_err(|error| format!("The test page could not be written: {error}"))
    })
    .await?;
    os_printers_print(kept.0.to_string_lossy().into_owned(), options).await
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The golden's 210 is this side's 210.0.
    fn floats(value: serde_json::Value) -> serde_json::Value {
        match value {
            serde_json::Value::Number(number) => number.as_f64().into(),
            serde_json::Value::Array(all) => all.into_iter().map(floats).collect(),
            serde_json::Value::Object(all) => serde_json::Value::Object(
                all.into_iter().map(|(key, of)| (key, floats(of))).collect(),
            ),
            other => other,
        }
    }

    fn reads_as_printed<T: Answer + Serialize>(golden: &serde_json::Value, key: &str) {
        for example in golden[key].as_array().unwrap() {
            let read: T = answer(&example.to_string()).unwrap_or_else(|| panic!("{key}"));
            assert_eq!(
                floats(serde_json::to_value(read).unwrap()),
                floats(example.clone())
            );
        }
    }

    /// Every example of the contract's golden, read and said again.
    #[test]
    fn what_ic_says_is_what_the_page_is_told() {
        let golden: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../../_shared/sandbox-contract/golden/intentic-os.json"
        ))
        .unwrap();
        reads_as_printed::<Printers>(&golden, "printers");
        reads_as_printed::<NearbyPrinters>(&golden, "nearbyPrinters");
        reads_as_printed::<Printed>(&golden, "printed");
        // A trouble a newer ic knows.
        assert_eq!(
            serde_json::from_str::<Problem>(r#""door-ajar""#).unwrap(),
            Problem::Other
        );
        assert_eq!(
            serde_json::from_str::<Failure>(r#""too-big""#).unwrap(),
            Failure::Other
        );
        assert_eq!(answer::<Printed>(r#"{"job":0,"printer":"a"}"#), None);
        assert_eq!(answer::<Printed>(r#"{"job":4,"printer":"--all"}"#), None);
    }

    #[test]
    fn each_is_asked_as_the_contract_spells_it() {
        assert_eq!(
            look_args(4).unwrap().join(" "),
            "os printers look --seconds 4 --json"
        );
        assert!(look_args(0).is_err() && look_args(61).is_err());
        assert_eq!(
            add_args("usb://Brother/HL-2030%20series?serial=J5J1", None)
                .unwrap()
                .join(" "),
            "os printers add usb://Brother/HL-2030%20series?serial=J5J1 --json"
        );
        let ann = Login {
            user: "-ann".into(),
            password: "hunter22".into(),
        };
        assert_eq!(
            add_args("192.168.1.40", Some(&ann)).unwrap().join(" "),
            "os printers add 192.168.1.40 --user=-ann --password-stdin --json"
        );
        assert_eq!(
            sign_in_args("ricoh", &ann).unwrap().join(" "),
            "os printers sign-in ricoh --user=-ann --password-stdin --json"
        );
        for odd in ["", "--json", "my printer", "a\0b"] {
            assert!(add_args(odd, None).is_err(), "{odd:?}");
        }
        for (user, password) in [("", "a"), ("ann:a", "a"), ("ann", ""), ("ann", "a\nb")] {
            let odd = Login {
                user: user.into(),
                password: password.into(),
            };
            assert!(odd.args().is_err(), "{user:?} {password:?}");
        }
        assert_eq!(
            printer_args("remove", "brother-hl-2030").unwrap(),
            ["os", "printers", "remove", "brother-hl-2030"]
        );
        for odd in ["", "-all", "../spool", "Brother", &"a".repeat(64)] {
            assert!(printer_args("prefer", odd).is_err(), "{odd:?}");
        }
    }

    #[test]
    fn a_file_is_printed_as_the_contract_spells_it() {
        let asked = |file: &str, options: serde_json::Value| {
            print_args(file, &serde_json::from_value(options).unwrap()).map(|args| args.join(" "))
        };
        #[cfg(unix)]
        assert_eq!(
            asked("/tmp/-draft.pdf", serde_json::json!({})).as_deref(),
            Ok("os printers print --json -- /tmp/-draft.pdf")
        );
        #[cfg(unix)]
        assert_eq!(
            asked(
                "/tmp/a.pdf",
                serde_json::json!({
                    "printer": "brother-hl-2030", "copies": 2, "pages": "1-3,5", "color": false,
                    "sides": "long", "paper": "iso_a4_210x297mm", "title": "-A"
                })
            )
            .as_deref(),
            Ok("os printers print --json --printer brother-hl-2030 --copies 2 --pages 1-3,5 --color off --sides long --paper iso_a4_210x297mm --title=-A -- /tmp/a.pdf")
        );
        for odd in [
            serde_json::json!({ "printer": "--all" }),
            serde_json::json!({ "copies": 0 }),
            serde_json::json!({ "pages": "3-" }),
            serde_json::json!({ "pages": "0" }),
            serde_json::json!({ "pages": "1,,2" }),
            serde_json::json!({ "paper": "A4" }),
            serde_json::json!({ "title": "" }),
        ] {
            assert!(asked("/tmp/a.pdf", odd.clone()).is_err(), "{odd}");
        }
        // Where this app runs is nobody's folder.
        assert!(asked("a.pdf", serde_json::json!({})).is_err());
    }

    #[test]
    fn a_test_page_is_a_picture_and_its_file_goes_with_the_print() {
        let encode = |bytes: &[u8]| base64::engine::general_purpose::STANDARD.encode(bytes);
        let drawn = [PNG, b"rest"].concat();
        assert_eq!(picture(&encode(&drawn)), Ok(drawn.clone()));
        assert!(picture(&encode(b"%PDF-1.7")).is_err());
        assert!(picture("no base64").is_err());
        assert!(picture(&"A".repeat(TEST_PAGE_MOST * 2)).is_err());
        let kept = Kept::new(&std::env::temp_dir(), &drawn).unwrap();
        let path = kept.0.clone();
        assert_eq!(std::fs::read(&path).unwrap(), drawn);
        drop(kept);
        assert!(!path.exists());
    }

    /// An ic of this test's own: a script, which goes with the value.
    #[cfg(unix)]
    struct Scripted(PathBuf);

    #[cfg(unix)]
    impl Scripted {
        fn new(script: &str) -> (Scripted, Image) {
            let folder = std::env::temp_dir().join(format!("intentic-ic-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&folder).unwrap();
            let ic = folder.join("ic");
            // Written by a shell, never by this process: a child another test forks meanwhile would hold the file open
            // for writing too, and running it then is "Text file busy".
            let wrote = std::process::Command::new("/bin/sh")
                .args([
                    "-c",
                    r#"printf '#!/bin/sh\n%s\n' "$1" >"$0" && chmod 755 "$0""#,
                ])
                .arg(&ic)
                .arg(script)
                .status()
                .unwrap();
            assert!(wrote.success());
            let release = folder.join("release.json");
            (Scripted(folder), Image { release, ic })
        }
    }

    #[cfg(unix)]
    impl Drop for Scripted {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_printer_gets_its_password_on_stdin_and_says_whether_it_took_it() {
        let script = r#"read word; [ "$word" = hunter22 ] && echo '{"printers":[]}' || { echo 'error: no' >&2; exit 9; }"#;
        let (_ic, image) = Scripted::new(script);
        let login = |password: &str| Login {
            user: "ann".into(),
            password: password.into(),
        };
        let args = owned(&["os", "printers", "add", "ricoh"]);
        assert_eq!(let_in(&image, &args, Some(&login("hunter22"))), Ok(true));
        assert_eq!(let_in(&image, &args, Some(&login("else"))), Ok(false));
        let (_ic, image) = Scripted::new("echo 'error: No printer answers.' >&2; exit 1");
        assert_eq!(
            let_in(&image, &args, None),
            Err("No printer answers.".into())
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_system_without_the_setting_has_none_and_a_failure_is_said() {
        for code in [
            EXIT_MISTAKE,
            super::super::EXIT_NOT_OS,
            super::super::EXIT_NO_SCREEN,
        ] {
            let (_ic, image) = Scripted::new(&format!("echo 'no such word' >&2; exit {code}"));
            assert_eq!(status(&image), Ok(None), "{code}");
        }
        let (_ic, image) = Scripted::new("echo 'The printing service is not running.' >&2; exit 1");
        assert_eq!(
            status(&image),
            Err("The printing service is not running.".into())
        );
        let (_ic, image) = Scripted::new(r#"echo '{"printers":[]}'"#);
        assert_eq!(status(&image), Ok(Some(Printers { printers: vec![] })));
    }
}
