//! A PAGE PRINTED ON INTENTIC OS (2026-12-31): the sheet over it where the person says where to and how (the web's
//! local/browser/print/), and the PDF that goes there. The engine lays it out as one, and again as the paper changes
//! (engine/prints.rs); what is a PDF already is printed as it is. `ic os printers print` puts it on paper, by way of the
//! screen (seams.rs). Elsewhere a page is printed by its engine's own dialog, and none of this is asked for.
//!
//! One sheet at a time on a tab. A page that prints itself while one is up, or time and again, is not heard; one an agent is
//! at work in has nobody to answer a sheet, and becomes a PDF in Downloads as it is asked for ([`keeps`]).
//!
//! The PDFs are in a folder of the browser's own, each until its sheet is answered. The strip that asks is drawn in the
//! engine, whose word is a stranger's (engine/container.rs): it names a sheet by its number and never a file, and calls back
//! only what was printed from here.

use super::view::{self, View};
use super::{is_own, refused, tell_of, Browser};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

/// A sheet of paper as it lies in a printer, in millimetres, `across` where the page lies on its side on it, and whether the
/// page's backgrounds are printed.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sheet {
    width: f64,
    height: f64,
    #[serde(default)]
    across: bool,
    #[serde(default)]
    ground: bool,
}

/// A4.
impl Default for Sheet {
    fn default() -> Self {
        Sheet {
            width: 210.0,
            height: 297.0,
            across: false,
            ground: false,
        }
    }
}

/// From a small label to a poster.
const LONGEST: std::ops::RangeInclusive<f64> = 10.0..=3000.0;

impl Sheet {
    fn is_any(&self) -> bool {
        LONGEST.contains(&self.width) && LONGEST.contains(&self.height)
    }
}

#[cfg(target_os = "linux")]
impl From<Sheet> for intentic_browser_wire::Sheet {
    fn from(sheet: Sheet) -> Self {
        intentic_browser_wire::Sheet {
            width: sheet.width,
            height: sheet.height,
            across: sheet.across,
            ground: sheet.ground,
        }
    }
}

/// How long after the last press or word of an agent's it is still at work in a tab.
const AT_WORK: Duration = Duration::from_secs(30);
/// And how long after it the keys for printing were its own.
const ITS_PRESS: Duration = Duration::from_secs(3);

/// Whether a page printed becomes a PDF in Downloads with nobody asked: nobody would answer. By the keys it is asked for by
/// whoever is at them, the person, or an agent that pressed something just now. Pure.
pub(super) fn keeps(by_hand: bool, is_agents: bool, since: Option<Duration>) -> bool {
    let within = |long: Duration| since.is_some_and(|since| since < long);
    if by_hand {
        within(ITS_PRESS)
    } else {
        is_agents || within(AT_WORK)
    }
}

/// How long a page has to be quiet before its own script gets another sheet: a press on the page's own button does, and one
/// that prints itself time and again does not.
const QUIET: Duration = Duration::from_secs(1);

/// The most that is kept of what was printed, for calling it back.
const RECENT: usize = 20;

/// One sheet that is up, and what is printed with it.
#[derive(Debug)]
struct Print {
    id: u32,
    tab: u32,
    title: String,
    /// The engine's number for it, which keeps the page for as long: none for a file that is printed as it is.
    laid: Option<u64>,
    /// The pages, once there are any.
    file: Option<PathBuf>,
    /// Those on their way, and the sheet they are laid out on.
    comes: Option<(PathBuf, Sheet)>,
    /// What the person wants meanwhile.
    next: Option<Sheet>,
    sheet: Sheet,
    /// How many times there were other pages.
    turn: u32,
    has_failed: bool,
    is_sending: bool,
}

/// As the page draws it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shown {
    id: u32,
    title: String,
    /// Another number, and there are other pages to read; at 0 there are none yet.
    turn: u32,
    /// What they are laid out on; none for a file that is printed as it is.
    #[serde(skip_serializing_if = "Option::is_none")]
    sheet: Option<Sheet>,
    /// Others are on their way.
    laying: bool,
    /// It could not be made, and there is nothing to print.
    failed: bool,
}

/// The sheets that are up, and what was printed.
#[derive(Default)]
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub struct Printing {
    up: Vec<Print>,
    /// When each tab's own script last asked for one while it could have none.
    quiet: Vec<(u32, Instant)>,
    /// PDFs a sheet waits for, by its tab and the address each is fetched from.
    awaited: Vec<(u32, String)>,
    /// The printer's numbers for what went there.
    sent: Vec<u32>,
    /// The paper of the last one, which the next begins on.
    last: Option<Sheet>,
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
impl Printing {
    fn of(&self, tab: u32) -> Option<&Print> {
        self.up.iter().find(|print| print.tab == tab)
    }

    fn get(&mut self, id: u32) -> Option<&mut Print> {
        self.up.iter_mut().find(|print| print.id == id)
    }

    pub fn shown(&self, tab: u32) -> Option<Shown> {
        let print = self.of(tab)?;
        Some(Shown {
            id: print.id,
            title: print.title.clone(),
            turn: print.turn,
            sheet: print.laid.map(|_| print.sheet),
            laying: print.comes.is_some(),
            failed: print.has_failed,
        })
    }

    /// Whether `tab` may have a sheet now.
    fn may(&mut self, tab: u32, by_hand: bool, now: Instant) -> bool {
        let is_up = self.of(tab).is_some() || self.awaited.iter().any(|(of, _)| *of == tab);
        let last = self.quiet.iter_mut().find(|(of, _)| *of == tab);
        let is_again = match last {
            Some((_, at)) => {
                let is_again = now.saturating_duration_since(*at) < QUIET;
                *at = now;
                is_again
            }
            None => {
                if !by_hand {
                    self.quiet.push((tab, now));
                }
                false
            }
        };
        !is_up && (by_hand || !is_again)
    }

    fn add(
        &mut self,
        (id, tab): (u32, u32),
        title: &str,
        laid: Option<u64>,
        across: bool,
        file: PathBuf,
    ) -> Sheet {
        let sheet = Sheet {
            across,
            ..self.last.unwrap_or_default()
        };
        self.up.push(Print {
            id,
            tab,
            title: title.trim().to_string(),
            laid,
            file: None,
            comes: Some((file, sheet)),
            next: None,
            sheet,
            turn: 0,
            has_failed: false,
            is_sending: false,
        });
        sheet
    }

    /// The person wants `id` on `sheet`: what the engine is to lay out into `file` now, or later where others are on their way.
    fn wants(&mut self, id: u32, sheet: Sheet, file: impl FnOnce() -> PathBuf) -> Option<Lays> {
        self.last = Some(Sheet {
            across: false,
            ..sheet
        });
        let print = self.get(id).filter(|print| !print.is_sending)?;
        let laid = print.laid?;
        if print.comes.is_some() {
            print.next = Some(sheet);
            return None;
        }
        Some(print.lays(laid, sheet, file()))
    }

    /// What goes to `file` is there, or is not to be. None where that is no page of a sheet's.
    fn heard(
        &mut self,
        file: &Path,
        is_there: bool,
        next: impl FnOnce() -> PathBuf,
    ) -> Option<Heard> {
        let print = self
            .up
            .iter_mut()
            .find(|print| print.comes.as_ref().is_some_and(|(at, _)| at == file))?;
        let (file, sheet) = print.comes.take()?;
        let mut heard = Heard {
            tab: print.tab,
            gone: None,
            lays: None,
        };
        if is_there {
            heard.gone = print.file.replace(file);
            print.sheet = sheet;
            print.turn += 1;
            print.has_failed = false;
        } else {
            heard.gone = Some(file);
            print.has_failed = print.file.is_none();
        }
        if let (Some(sheet), Some(laid)) = (print.next.take(), print.laid) {
            heard.lays = Some(print.lays(laid, sheet, next()));
        }
        Some(heard)
    }

    /// Sheet `id` is answered, or went with its tab.
    fn end(&mut self, id: u32, now: Instant) -> Option<Print> {
        let at = self.up.iter().position(|print| print.id == id)?;
        let print = self.up.remove(at);
        if let Some((_, at)) = self.quiet.iter_mut().find(|(tab, _)| *tab == print.tab) {
            *at = now;
        }
        Some(print)
    }
}

/// What the engine is to lay out, by its own number for it, and where.
#[derive(Debug, PartialEq)]
struct Lays(u64, PathBuf, Sheet);

struct Heard {
    tab: u32,
    /// A file nobody needs any more.
    gone: Option<PathBuf>,
    lays: Option<Lays>,
}

impl Print {
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    fn lays(&mut self, laid: u64, sheet: Sheet, file: PathBuf) -> Lays {
        self.comes = Some((file.clone(), sheet));
        Lays(laid, file, sheet)
    }

    /// Its files go. One a printer is just being given goes once it has it ([`browser_print`]).
    fn clear(&self) {
        let comes = self.comes.iter().map(|(file, _)| file);
        let has = self.file.iter().filter(|_| !self.is_sending);
        for file in comes.chain(has) {
            let _ = std::fs::remove_file(file);
        }
    }
}

/* WHERE THEY ARE. */

fn folder(app: &AppHandle) -> PathBuf {
    app.state::<Browser>().folder.join("printing")
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn fresh(app: &AppHandle) -> PathBuf {
    folder(app).join(format!("{}.pdf", uuid::Uuid::new_v4()))
}

/// Empty: what an app that ended left there nobody prints.
pub(super) fn begin(folder: &Path) {
    let folder = folder.join("printing");
    let _ = std::fs::remove_dir_all(&folder);
    if cfg!(target_os = "linux") {
        let _ = std::fs::create_dir_all(&folder);
    }
}

/// What the PDF of a page called `title` goes by among the downloads. Pure.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(super) fn named(title: &str) -> String {
    let title = title.replace(['/', '\\', '\0'], "-");
    let title = title.trim();
    let name = title.strip_suffix(".pdf").unwrap_or(title);
    let name = if name.is_empty() { "page" } else { name };
    // A name on a disk has 255 bytes, some of them for the number of one that is there already.
    let mut short = name;
    while short.len() > 200 {
        short = &short[..short.floor_char_boundary(short.len() - 1)];
    }
    format!("{short}.pdf")
}

/* WHAT THE ENGINE SAYS OF ONE. */

/// Tab `tab` is to be printed: a sheet comes up over it, and its pages are laid out into the file, on the sheet. `laid` is
/// the engine's number for it, none for a file that is printed as it is; `across`, it begins on its side.
#[cfg(target_os = "linux")]
pub(super) fn opens(
    app: &AppHandle,
    tab: u32,
    title: &str,
    laid: Option<u64>,
    across: bool,
) -> (PathBuf, Sheet) {
    let browser = app.state::<Browser>();
    let file = fresh(app);
    let sheet = browser
        .printing()
        .add((browser.id(), tab), title, laid, across, file.clone());
    comes_up(app, tab);
    (file, sheet)
}

/// Whether a page is printed so on this computer, by the browser's own engine.
pub(super) fn is_here(app: &AppHandle) -> bool {
    #[cfg(target_os = "linux")]
    return super::engine::container::is_wanted() && super::engine::is_running(app);
    #[cfg(not(target_os = "linux"))]
    {
        let _ = app;
        false
    }
}

/// The person wants tab `tab`'s page printed.
pub(super) fn press(app: &AppHandle, tab: u32) {
    #[cfg(target_os = "linux")]
    super::engine::print(app, tab);
    #[cfg(not(target_os = "linux"))]
    let _ = (app, tab);
}

/// Whether one may.
#[cfg(target_os = "linux")]
pub(super) fn may_open(app: &AppHandle, tab: u32, by_hand: bool) -> bool {
    let browser = app.state::<Browser>();
    let may = browser.printing().may(tab, by_hand, Instant::now());
    may
}

/// What the engine fetches next for tab `tab` from `url` is to be printed.
#[cfg(target_os = "linux")]
pub(super) fn awaits(app: &AppHandle, tab: u32, url: &str, title: &str) {
    let browser = app.state::<Browser>();
    let file = fresh(app);
    let mut printing = browser.printing();
    printing.add((browser.id(), tab), title, None, false, file);
    printing.awaited.push((tab, url.to_string()));
    drop(printing);
    comes_up(app, tab);
}

/// Where that is to go, where `url` is it.
#[cfg(target_os = "linux")]
pub(super) fn fetched_to(app: &AppHandle, tab: u32, url: &str) -> Option<PathBuf> {
    let browser = app.state::<Browser>();
    let mut printing = browser.printing();
    let at = printing
        .awaited
        .iter()
        .position(|(of, from)| *of == tab && from == url)?;
    printing.awaited.remove(at);
    let (file, _) = printing.of(tab)?.comes.clone()?;
    Some(file)
}

/// The sheet takes the keyboard where its tab is the one in front: Enter prints and Escape does not.
#[cfg(target_os = "linux")]
fn comes_up(app: &AppHandle, tab: u32) {
    tell_of(app, tab);
    let host = app
        .state::<Browser>()
        .with_host_of(tab, |label, host| {
            (host.tab() == Some(tab)).then(|| label.to_string())
        })
        .flatten();
    if let Some(host) = host.and_then(|label| view::of(app, &label)) {
        host.set_focus();
    }
}

/// `file` is whole, or is not to be. Whether it was one of a sheet's.
#[cfg(target_os = "linux")]
pub(super) fn heard(app: &AppHandle, file: &Path, state: super::downloads::State) -> bool {
    use super::downloads::State;
    if !file.starts_with(folder(app)) {
        return false;
    }
    if state == State::Going {
        return true;
    }
    let browser = app.state::<Browser>();
    let heard = browser
        .printing()
        .heard(file, state == State::Done, || fresh(app));
    let Some(heard) = heard else {
        // Its sheet is gone.
        let _ = std::fs::remove_file(file);
        return true;
    };
    if let Some(gone) = heard.gone {
        let _ = std::fs::remove_file(gone);
    }
    if let Some(lays) = heard.lays {
        lay(app, lays);
    }
    tell_of(app, heard.tab);
    true
}

fn lay(app: &AppHandle, Lays(print, file, sheet): Lays) {
    #[cfg(target_os = "linux")]
    super::engine::lay_out(app, print, file, sheet.into());
    #[cfg(not(target_os = "linux"))]
    let _ = (app, print, file, sheet);
}

/// The engine ended, and lays out nothing more.
#[cfg(target_os = "linux")]
pub(super) fn broke(app: &AppHandle) {
    let browser = app.state::<Browser>();
    let coming: Vec<PathBuf> = {
        let mut printing = browser.printing();
        printing.awaited.clear();
        let of = |print: &mut Print| {
            print.laid = None;
            print.next = None;
            print.comes.as_ref().map(|(file, _)| file.clone())
        };
        printing.up.iter_mut().filter_map(of).collect()
    };
    for file in coming {
        heard(app, &file, super::downloads::State::Failed);
    }
}

/* ITS END. */

fn end(app: &AppHandle, id: u32) {
    let ended = app.state::<Browser>().printing().end(id, Instant::now());
    if let Some(print) = ended {
        gone(app, &print);
        tell_of(app, print.tab);
    }
}

fn gone(app: &AppHandle, print: &Print) {
    print.clear();
    #[cfg(target_os = "linux")]
    if let Some(laid) = print.laid {
        super::engine::print_ends(app, laid);
    }
    #[cfg(not(target_os = "linux"))]
    let _ = app;
}

/// Tab `tab` is gone.
pub(super) fn page_gone(app: &AppHandle, tab: u32) {
    let ended = {
        let browser = app.state::<Browser>();
        let mut printing = browser.printing();
        printing.quiet.retain(|(of, _)| *of != tab);
        printing.awaited.retain(|(of, _)| *of != tab);
        let id = printing.of(tab).map(|print| print.id);
        id.and_then(|id| printing.end(id, Instant::now()))
    };
    if let Some(print) = ended {
        gone(app, &print);
    }
}

/* WHAT THE PERSON SAYS OF IT. */

const GONE: &str = "That is not being printed any more.";

/// The sheet `id` of a tab of `webview`'s own window, by what `work` makes of it.
fn with<T>(webview: &View, id: u32, work: impl FnOnce(&mut Print) -> T) -> Result<T, String> {
    refused(webview)?;
    let app = webview.app_handle();
    let browser = app.state::<Browser>();
    let tab = browser.printing().get(id).map(|print| print.tab);
    if !tab.is_some_and(|tab| is_own(app, webview.label(), tab)) {
        return Err(GONE.into());
    }
    let mut printing = browser.printing();
    printing.get(id).map(work).ok_or_else(|| GONE.into())
}

/// The printers of this computer, the preferred one first (the contract's intentic-os-printers.ts); null where it has no
/// such setting.
#[tauri::command]
pub async fn browser_printers(webview: View) -> Result<Option<Value>, String> {
    refused(&webview)?;
    crate::seams::screen().printers().await
}

/// The system settings, where one is added.
#[tauri::command]
pub async fn browser_printers_settings(webview: View) -> Result<(), String> {
    refused(&webview)?;
    let app = webview.app_handle().clone();
    let on_main = app.clone();
    on_main
        .run_on_main_thread(move || {
            let section = crate::setup_link::SettingsSection::Printers;
            crate::seams::screen().settings(&app, section);
        })
        .map_err(|error| error.to_string())
}

/// Its pages on another sheet.
#[tauri::command]
pub async fn browser_print_lay(webview: View, id: u32, sheet: Sheet) -> Result<(), String> {
    with(&webview, id, |_| ())?;
    if !sheet.is_any() {
        return Err("There is no such paper.".into());
    }
    let app = webview.app_handle();
    let lays = {
        let browser = app.state::<Browser>();
        let mut printing = browser.printing();
        printing.wants(id, sheet, || fresh(app))
    };
    if let Some(lays) = lays {
        lay(app, lays);
        tell_of(app, with(&webview, id, |print| print.tab)?);
    }
    Ok(())
}

/// Its pages as they are now, a PDF.
#[tauri::command]
pub async fn browser_print_pages(webview: View, id: u32) -> Result<tauri::ipc::Response, String> {
    let file = with(&webview, id, |print| print.file.clone())?.ok_or(GONE)?;
    let read = tauri::async_runtime::spawn_blocking(move || std::fs::read(file)).await;
    match read {
        Ok(Ok(bytes)) => Ok(tauri::ipc::Response::new(bytes)),
        _ => Err(GONE.into()),
    }
}

/// What a printer is given it as: `options` with its title.
fn entitled(mut options: Value, title: &str) -> Value {
    let mut short = title.trim();
    while short.encode_utf16().count() > 255 {
        short = &short[..short.floor_char_boundary(short.len() - 1)];
    }
    if let Some(options) = options.as_object_mut() {
        options.remove("title");
        if !short.is_empty() {
            options.insert("title".into(), short.into());
        }
    }
    options
}

/// On paper it goes, as `options` say (the contract's `IntenticOsPrintOptionsSchema`): what became of it. Where it cannot,
/// why, in ic's words, and the sheet stays.
#[tauri::command]
pub async fn browser_print(webview: View, id: u32, options: Value) -> Result<Value, String> {
    let (file, title) = with(&webview, id, |print| {
        let is_free = print.comes.is_none() && !std::mem::replace(&mut print.is_sending, true);
        let file = print.file.clone().filter(|_| is_free);
        if file.is_none() && is_free {
            print.is_sending = false;
        }
        Some((file?, print.title.clone()))
    })?
    .ok_or("Its pages are not there yet.")?;
    let app = webview.app_handle();
    let options = entitled(options, &title);
    let printed = crate::seams::screen().print(file.clone(), options).await;
    let browser = app.state::<Browser>();
    let is_up = {
        let mut printing = browser.printing();
        let print = printing.get(id);
        let is_up = print.is_some();
        if let Some(print) = print {
            print.is_sending = false;
        }
        is_up
    };
    if !is_up {
        // The tab was closed meanwhile, and left this for here.
        let _ = std::fs::remove_file(file);
    }
    let printed = printed?;
    if let Some(job) = printed.get("job").and_then(Value::as_u64) {
        let mut printing = browser.printing();
        printing.sent.extend(u32::try_from(job));
        let old = printing.sent.len().saturating_sub(RECENT);
        printing.sent.drain(..old);
    }
    end(app, id);
    Ok(printed)
}

/// What was just printed from here is not wanted after all.
#[tauri::command]
pub async fn browser_print_cancel(webview: View, job: u32) -> Result<(), String> {
    refused(&webview)?;
    let is_ours = {
        let browser = webview.app_handle().state::<Browser>();
        let printing = browser.printing();
        printing.sent.contains(&job)
    };
    if !is_ours {
        return Err(GONE.into());
    }
    crate::seams::screen().unprint(job).await
}

/// Among the downloads it goes, as the PDF it is.
#[tauri::command]
pub async fn browser_print_save(webview: View, id: u32) -> Result<(), String> {
    let (file, tab, title) = with(&webview, id, |print| {
        let file = print.file.clone().filter(|_| print.comes.is_none());
        Some((file?, print.tab, print.title.clone()))
    })?
    .ok_or("Its pages are not there yet.")?;
    let app = webview.app_handle();
    #[cfg(target_os = "linux")]
    {
        use super::downloads::{self, State};
        let name = named(&title);
        let to = downloads::begin(app, Some(tab), "", name.as_ref())
            .ok_or("There is no folder for it.")?;
        let at = to.clone();
        let copied = tauri::async_runtime::spawn_blocking(move || std::fs::copy(file, at)).await;
        match copied {
            Ok(Ok(size)) => downloads::heard(app, &to, size, Some(size), State::Done),
            Ok(Err(error)) => {
                downloads::heard(app, &to, 0, None, State::Failed);
                return Err(error.to_string());
            }
            Err(error) => return Err(error.to_string()),
        }
    }
    #[cfg(not(target_os = "linux"))]
    let _ = (file, tab, title);
    end(app, id);
    Ok(())
}

/// It is not to be printed.
#[tauri::command]
pub async fn browser_print_end(webview: View, id: u32) -> Result<(), String> {
    with(&webview, id, |_| ())?;
    end(webview.app_handle(), id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const TAB: u32 = 7;

    fn up(printing: &mut Printing, id: u32, laid: Option<u64>) {
        printing.add((id, TAB), " A page ", laid, false, format!("{id}-0").into());
    }

    #[test]
    fn nobody_is_asked_where_an_agent_is_at_work() {
        let since = |seconds| Some(Duration::from_secs(seconds));
        // A page's own script: an agent's tab always, the person's while one is at work in it.
        assert!(keeps(false, true, None) && keeps(false, false, since(20)));
        assert!(!keeps(false, false, None) && !keeps(false, false, since(40)));
        // The keys: the person's, but for a moment after an agent pressed something.
        assert!(!keeps(true, true, None) && !keeps(true, false, since(10)));
        assert!(keeps(true, false, since(1)));
    }

    #[test]
    fn a_page_has_one_sheet_and_gets_no_other_by_asking_time_and_again() {
        let mut printing = Printing::default();
        let start = Instant::now();
        let at = |tenths: u32| start + Duration::from_millis(100) * tenths;
        assert!(printing.may(TAB, false, at(0)));
        up(&mut printing, 1, Some(1));
        assert!(!printing.may(TAB, false, at(1)) && !printing.may(TAB, true, at(2)));
        assert!(printing.may(8, false, at(2)));
        printing.end(1, at(30));
        // It asks every half a second, and the person's own press does all the same.
        for tenths in (31..100).step_by(5) {
            assert!(!printing.may(TAB, false, at(tenths)), "{tenths}");
        }
        assert!(printing.may(TAB, true, at(100)));
        assert!(printing.may(TAB, false, at(120)));
    }

    #[test]
    fn a_pdf_that_is_fetched_is_as_good_as_a_sheet_that_is_up() {
        let mut printing = Printing::default();
        printing.awaited.push((TAB, "https://a.test/b.pdf".into()));
        assert!(!printing.may(TAB, true, Instant::now()));
        assert!(printing.may(8, true, Instant::now()));
    }

    #[test]
    fn its_pages_are_the_last_that_came() {
        let mut printing = Printing::default();
        let none = || -> PathBuf { unreachable!() };
        up(&mut printing, 1, Some(40));
        let shown = printing.shown(TAB).unwrap();
        assert_eq!(
            (shown.title.as_str(), shown.turn, shown.laying),
            ("A page", 0, true)
        );
        let letter = Sheet {
            width: 215.9,
            height: 279.4,
            ..Sheet::default()
        };
        let across = Sheet {
            across: true,
            ..letter
        };
        // Wanted while the first are on their way: laid out once those are there, and only as it was wanted last.
        assert_eq!(printing.wants(1, letter, none), None);
        assert_eq!(printing.wants(1, across, none), None);
        let heard = printing.heard(Path::new("1-0"), true, || "1-1".into());
        let heard = heard.unwrap();
        assert_eq!(heard.lays, Some(Lays(40, "1-1".into(), across)));
        assert_eq!(heard.gone, None);
        assert_eq!(printing.shown(TAB).unwrap().sheet, Some(Sheet::default()));
        let heard = printing.heard(Path::new("1-1"), true, none).unwrap();
        assert_eq!(heard.gone, Some("1-0".into()));
        let shown = printing.shown(TAB).unwrap();
        assert_eq!(
            (shown.turn, shown.laying, shown.sheet),
            (2, false, Some(across))
        );
        // Gone on to another page meanwhile, there are no others, and the ones there are stay.
        let lays = printing.wants(1, letter, || "1-2".into());
        assert_eq!(lays, Some(Lays(40, "1-2".into(), letter)));
        let heard = printing.heard(Path::new("1-2"), false, none).unwrap();
        assert_eq!(heard.gone, Some("1-2".into()));
        let shown = printing.shown(TAB).unwrap();
        assert_eq!(
            (shown.turn, shown.failed, shown.sheet),
            (2, false, Some(across))
        );
        // The next begins on that paper, and upright.
        printing.end(1, Instant::now());
        up(&mut printing, 2, None);
        assert_eq!(printing.of(TAB).unwrap().sheet, letter);
        // One printed as it is has no paper of its own, and none is laid out.
        assert_eq!(printing.shown(TAB).unwrap().sheet, None);
        assert_eq!(printing.wants(2, across, none), None);
        assert!(printing.heard(Path::new("1-1"), true, none).is_none());
        printing.heard(Path::new("2-0"), false, none).unwrap();
        assert!(printing.shown(TAB).unwrap().failed);
    }

    #[test]
    fn a_printed_page_is_named_after_its_title() {
        assert_eq!(named("Your order, 12/3"), "Your order, 12-3.pdf");
        assert_eq!(named("words.pdf"), "words.pdf");
        assert_eq!(named("  "), "page.pdf");
        let long = named(&"é".repeat(300));
        assert!(long.len() <= 204 && long.ends_with("é.pdf"));
    }

    #[test]
    fn a_printer_is_told_the_title_the_page_has() {
        let options = json!({ "copies": 2, "title": "Another" });
        assert_eq!(
            entitled(options.clone(), " Your order "),
            json!({ "copies": 2, "title": "Your order" })
        );
        assert_eq!(entitled(options, ""), json!({ "copies": 2 }));
        let long = entitled(json!({}), &"é".repeat(300));
        assert_eq!(long["title"].as_str().unwrap().chars().count(), 255);
    }

    #[test]
    fn paper_is_from_a_label_to_a_poster() {
        let read = |sheet: Value| serde_json::from_value::<Sheet>(sheet).unwrap();
        assert!(read(json!({ "width": 62, "height": 29 })).is_any());
        assert!(!read(json!({ "width": 0, "height": 297 })).is_any());
        assert!(!read(json!({ "width": 1e9, "height": 297 })).is_any());
    }
}
