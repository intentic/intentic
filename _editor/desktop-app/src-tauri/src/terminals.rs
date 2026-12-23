//! TERMINALS ON THIS COMPUTER (2026-12-22; docs/architecture/browser.md): the person's own shells, opened from a local
//! window's Terminal and drawn by the editor's own terminal panel. The shells are the ones `intentic-remoted` opens for a
//! sandbox (`_devices/remoted/crates/terminals`): the same programs, screen and hub, here with no sandbox, no uplink and
//! no port. A page reaches them over the app's own commands, which only the local windows are granted
//! (capabilities/local.json), so nothing listens for a connection another program or another page could make.
//!
//! WHOSE THEY ARE. A terminal belongs to the folder its window shows, which the app knows and the page never says
//! (local.rs `folder_of`): it starts there, and only a window on that folder lists, opens or ends it. A folder inside a
//! WSL distro opens that distro's own shell. A document opened alone has no folder, so no terminals.
//!
//! HOW LONG THEY LIVE. Past the page and past the window, as a sandbox's do, until their program exits, their tab is
//! closed, or the app quits, which ends every program they started ([`before_exit`]) and asks first while one is running
//! something (windows/quit_card.rs).

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Manager, State, Webview};
use terminals::environments::Environment;
use terminals::outbox::Taken;
use terminals::procs;
use terminals::session::{Controls, Seat, Session};
use terminals::shell;

/// Terminals open at once, over every folder: past it one more is refused, in words.
const MOST: usize = 64;

/// One message's bytes at most.
const FRAME_MAX: usize = 256 * 1024;

/// How far a viewer may be behind in what it has drawn before it is sent no more. Without it a `yes` fills the page's
/// queue faster than it can draw; held back here, the terminal's own outbox drops the backlog and draws the screen afresh.
const AHEAD: u64 = 1024 * 1024;

/// A page that has said nothing this long is gone without a word (reloaded, crashed): the editor pings every 30 s.
const SILENT: Duration = Duration::from_secs(90);

/// How long a quit waits for what the terminals started to end by itself before it is killed.
const EXIT_PATIENCE: Duration = Duration::from_millis(1200);

type Key = (PathBuf, String);

/// One viewer: a terminal a page is drawing.
struct Viewer {
    /// The webview that opened it, the only one that may type in it.
    page: String,
    said: Channel<InvokeResponseBody>,
    controls: Controls,
    /// Bytes its page has drawn.
    drawn: AtomicU64,
    heard: Mutex<Instant>,
    /// The page let it go: a closed tab, a page reloading.
    left: AtomicBool,
    /// Rung when `drawn` moves or the viewer leaves.
    moved: tokio::sync::Notify,
}

#[derive(Default)]
pub struct Terminals {
    open: Mutex<HashMap<Key, Arc<Session>>>,
    viewers: Mutex<HashMap<u64, Arc<Viewer>>>,
    next: AtomicU64,
    /// Held while one is being opened, so two asks for one name open one shell.
    opening: tokio::sync::Mutex<()>,
}

fn held<T>(lock: &Mutex<T>) -> MutexGuard<'_, T> {
    lock.lock().unwrap_or_else(PoisonError::into_inner)
}

/// A terminal, as its folder's windows list it.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Listed {
    name: String,
    /// What its program calls itself, or the shell's name.
    title: String,
    /// What runs in front of the shell; absent at its prompt, and in a distro's shell on Windows, which only
    /// [`running`] asks about.
    #[serde(skip_serializing_if = "Option::is_none")]
    command: Option<String>,
    opened_at: u64,
}

/// What a page says on a terminal it draws: the editor's terminal protocol (browser-wire's `TerminalClientMessage`), and
/// how much it has drawn.
#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Said {
    Input { data: String },
    Resize { cols: u16, rows: u16 },
    Away,
    Ping,
    Kill,
    Drawn { bytes: u64 },
    Leave,
}

/// What a page is told besides the terminal's bytes: browser-wire's `TerminalServerMessage`, and `closed` for a viewer
/// let go of here while its terminal runs on.
#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum Told {
    Grid {
        cols: u16,
        rows: u16,
    },
    Exit {
        code: i32,
        #[serde(skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
    },
    Foreground {
        #[serde(skip_serializing_if = "Option::is_none")]
        command: Option<String>,
    },
    Pong,
    Closed,
}

fn tell(page: &Channel<InvokeResponseBody>, told: &Told) -> bool {
    serde_json::to_string(told).is_ok_and(|json| page.send(InvokeResponseBody::Json(json)).is_ok())
}

/// Where a folder's shell runs and starts: a folder in a WSL distro is that distro's, by its own path there.
fn place_of(folder: &Path) -> (Environment, String) {
    let shown = folder.to_string_lossy();
    let inside = [r"\\wsl.localhost\", r"\\wsl$\"]
        .iter()
        .find_map(|prefix| shown.strip_prefix(prefix));
    if let Some(inside) = inside {
        let (distro, path) = inside.split_once('\\').unwrap_or((inside, ""));
        if let Some(environment) = Environment::parse(&format!("wsl:{distro}")) {
            return (environment, format!("/{}", path.replace('\\', "/")));
        }
    }
    (Environment::Native, shown.into_owned())
}

/// An AppImage starts the app with its own files put in front of the system's (`LD_LIBRARY_PATH`, `GTK_PATH`,
/// `XDG_DATA_DIRS`…), which a program the person runs from their shell would load instead of the system's. What each
/// variable reads without the image's folder: `None` for one that was only ever the image's.
fn outside_the_image(
    vars: impl IntoIterator<Item = (OsString, OsString)>,
    image: &Path,
) -> Vec<(OsString, Option<OsString>)> {
    let own = ["APPDIR", "APPIMAGE", "ARGV0", "OWD"];
    vars.into_iter()
        .filter_map(|(name, value)| {
            if own.iter().any(|own| name == *own) {
                return Some((name, None));
            }
            let parts: Vec<PathBuf> = std::env::split_paths(&value).collect();
            let kept: Vec<&PathBuf> = parts
                .iter()
                .filter(|part| !part.starts_with(image))
                .collect();
            if kept.len() == parts.len() {
                return None;
            }
            let left = std::env::join_paths(kept)
                .ok()
                .filter(|left| !left.is_empty());
            Some((name, left))
        })
        .collect()
}

/// A name a page may give a terminal: what the editor makes (`web-1a2b3c4d`).
fn a_name(name: &str) -> bool {
    (1..=64).contains(&name.len())
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

const NO_FOLDER: &str =
    "This window shows a document, which has no terminals. Open its folder first.";

fn folder(app: &AppHandle, page: &Webview) -> Result<PathBuf, String> {
    crate::local::folder_of(app, page.label()).ok_or_else(|| NO_FOLDER.to_string())
}

/// The terminals of the folder this window shows, oldest first.
#[tauri::command]
pub fn terminals_list(
    app: AppHandle,
    webview: Webview,
    state: State<'_, Terminals>,
) -> Vec<Listed> {
    let Ok(folder) = folder(&app, &webview) else {
        return Vec::new();
    };
    let mut listed: Vec<Listed> = held(&state.open)
        .iter()
        .filter(|((of, _), _)| *of == folder)
        .map(|((_, name), session)| Listed {
            name: name.clone(),
            title: held(&session.info.title).clone(),
            command: held(&session.info.front).clone(),
            opened_at: session.info.created_at,
        })
        .collect();
    listed.sort_by_key(|terminal| terminal.opened_at);
    listed
}

/// Draws the terminal `name` on this page from now on, opening it in the window's folder when there is none of that name.
/// Its bytes and what is said of it arrive on `said`; the answer is the viewer the page speaks as.
#[tauri::command]
pub async fn terminal_attach(
    app: AppHandle,
    webview: Webview,
    name: String,
    cols: u16,
    rows: u16,
    away: bool,
    said: Channel<InvokeResponseBody>,
) -> Result<u64, String> {
    if !a_name(&name) {
        return Err("A terminal's name is letters, digits, - and _.".into());
    }
    let folder = folder(&app, &webview)?;
    let session = opened(&app, (folder, name), cols.max(1), rows.max(1)).await?;
    let state = app.state::<Terminals>();
    let id = state.next.fetch_add(1, Ordering::Relaxed) + 1;
    let seat = session.join(id, cols, rows, !away, false);
    let viewer = Arc::new(Viewer {
        page: webview.label().to_string(),
        said,
        controls: seat.controls(),
        drawn: AtomicU64::new(0),
        heard: Mutex::new(Instant::now()),
        left: AtomicBool::new(false),
        moved: tokio::sync::Notify::new(),
    });
    held(&state.viewers).insert(id, viewer.clone());
    tauri::async_runtime::spawn(async move {
        draw(&seat, &viewer).await;
        held(&app.state::<Terminals>().viewers).remove(&id);
    });
    Ok(id)
}

async fn opened(app: &AppHandle, key: Key, cols: u16, rows: u16) -> Result<Arc<Session>, String> {
    let state = app.state::<Terminals>();
    let _one = state.opening.lock().await;
    if let Some(session) = held(&state.open).get(&key) {
        return Ok(session.clone());
    }
    if held(&state.open).len() >= MOST {
        return Err(format!(
            "{MOST} terminals are open on this computer. Close one first."
        ));
    }
    let (environment, cwd) = place_of(&key.0);
    let mut launch = shell::launch(&environment, None, Some(&cwd), None)
        .await
        .map_err(|refusal| refusal.0)?;
    if let Some(image) = std::env::var_os("APPDIR").filter(|dir| !dir.is_empty()) {
        for (name, value) in outside_the_image(std::env::vars_os(), Path::new(&image)) {
            match value {
                Some(value) => launch.command.env(name, value),
                None => launch.command.env_remove(name),
            }
        }
    }
    #[cfg(target_os = "linux")]
    if let Some(name) = crate::page_sandbox::own_variable() {
        launch.command.env_remove(name);
    }
    let (app, ended_key) = (app.clone(), key.clone());
    let session = tauri::async_runtime::spawn_blocking(move || {
        let name = ended_key.1.clone();
        Session::start(name, environment.name(), launch, cols, rows, move |_| {
            held(&app.state::<Terminals>().open).remove(&ended_key);
            // A quit that waits, or asks, about running terminals looks again.
            crate::changes::said();
        })
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| format!("The shell did not start: {error:#}"))?;
    held(&state.open).insert(key, session.clone());
    Ok(session)
}

/// Sends a viewer what its terminal says until either goes.
async fn draw(seat: &Seat, viewer: &Viewer) {
    let page = &viewer.said;
    let mut sent: u64 = 0;
    loop {
        if viewer.left.load(Ordering::SeqCst) {
            return;
        }
        if held(&viewer.heard).elapsed() >= SILENT {
            tell(page, &Told::Closed);
            return;
        }
        let ahead = sent.saturating_sub(viewer.drawn.load(Ordering::Relaxed)) >= AHEAD;
        let taken = if ahead {
            Taken::Nothing
        } else {
            seat.outbox.take(FRAME_MAX)
        };
        let going = match taken {
            Taken::Grid(cols, rows) => tell(page, &Told::Grid { cols, rows }),
            Taken::Foreground(command) => tell(page, &Told::Foreground { command }),
            Taken::Bytes(bytes) => {
                sent += bytes.len() as u64;
                page.send(InvokeResponseBody::Raw(bytes.to_vec())).is_ok()
            }
            Taken::Ended(code, reason) => {
                tell(page, &Told::Exit { code, reason });
                return;
            }
            Taken::Resync => {
                seat.resync();
                true
            }
            Taken::Nothing => {
                let left = SILENT.saturating_sub(held(&viewer.heard).elapsed());
                tokio::select! {
                    () = seat.outbox.changed(), if !ahead => {}
                    () = viewer.moved.notified() => {}
                    () = tokio::time::sleep(left) => {}
                }
                true
            }
        };
        if !going {
            return;
        }
    }
}

/// What a page says on a terminal it draws, in the order it was said. Only the page that opened the viewer is heard.
#[tauri::command]
pub fn terminal_say(webview: Webview, state: State<'_, Terminals>, viewer: u64, said: Vec<Said>) {
    let Some(viewer) = held(&state.viewers).get(&viewer).cloned() else {
        return;
    };
    if viewer.page != webview.label() {
        return;
    }
    *held(&viewer.heard) = Instant::now();
    for said in said {
        viewer.hear(said);
    }
}

impl Viewer {
    fn hear(&self, said: Said) {
        match said {
            Said::Input { data } => self.controls.input(data.into_bytes()),
            Said::Resize { cols, rows } => self.controls.resize(cols, rows),
            Said::Away => self.controls.away(),
            Said::Kill => self.controls.kill(),
            Said::Ping => {
                tell(&self.said, &Told::Pong);
            }
            Said::Drawn { bytes } => {
                self.drawn.fetch_max(bytes, Ordering::Relaxed);
                self.moved.notify_one();
            }
            Said::Leave => {
                self.left.store(true, Ordering::SeqCst);
                self.moved.notify_one();
            }
        }
    }
}

/// Ends the terminal `name` of the folder this window shows, with everything its shell started.
#[tauri::command]
pub fn terminal_close(app: AppHandle, webview: Webview, state: State<'_, Terminals>, name: String) {
    let Ok(folder) = folder(&app, &webview) else {
        return;
    };
    let session = held(&state.open).get(&(folder, name)).cloned();
    if let Some(session) = session {
        session.end("closed");
    }
}

/// How many terminals are running something, which a quit would end: none at their prompts.
pub fn running(app: &AppHandle) -> usize {
    let open: Vec<Arc<Session>> = held(&app.state::<Terminals>().open)
        .values()
        .cloned()
        .collect();
    let busy = open.iter().filter(|session| session.busy()).count();
    #[cfg(windows)]
    let busy = busy + running_in_distros(&open);
    busy
}

/// How long a quit waits to hear what a distro's terminals run. Its distro is up already, since the terminal is.
#[cfg(windows)]
const DISTRO_PATIENCE: Duration = Duration::from_secs(2);

/// The terminals of `open` that run something inside a WSL distro, each distro asked once and all at the same time. One
/// that does not answer may be busy with any of them, so all of its count: asking once too often ends nobody's work.
#[cfg(windows)]
fn running_in_distros(open: &[Arc<Session>]) -> usize {
    let mut names: HashMap<String, Vec<&str>> = HashMap::new();
    for session in open {
        if let Some(Environment::Wsl(distro)) = Environment::parse(&session.info.environment) {
            names.entry(distro).or_default().push(&session.info.session);
        }
    }
    std::thread::scope(|scope| {
        let asked: Vec<_> = names
            .iter()
            .map(|(distro, names)| {
                scope.spawn(
                    move || match terminals::consoles::busy_in(distro, DISTRO_PATIENCE) {
                        Some(busy) => names
                            .iter()
                            .filter(|name| busy.iter().any(|one| one == *name))
                            .count(),
                        None => names.len(),
                    },
                )
            })
            .collect();
        asked
            .into_iter()
            .map(|one| one.join().unwrap_or_default())
            .sum()
    })
}

/// The app is going: every terminal ends, and what one leaves running past the patience is killed.
pub fn before_exit(app: &AppHandle) {
    let ending: Vec<Arc<Session>> = held(&app.state::<Terminals>().open)
        .values()
        .cloned()
        .collect();
    if ending.is_empty() {
        return;
    }
    for session in &ending {
        session.end("Intentic quit");
    }
    let state = app.state::<Terminals>();
    tauri::async_runtime::block_on(async {
        let _ = tokio::time::timeout(EXIT_PATIENCE, async {
            loop {
                let seen = procs::session_ended();
                if held(&state.open).is_empty() && procs::ending() == 0 {
                    return;
                }
                tokio::select! {
                    () = seen => {}
                    // A terminal leaving `open` rings nothing here; its program's end comes with it within a moment.
                    () = tokio::time::sleep(Duration::from_millis(50)) => {}
                }
            }
        })
        .await;
    });
    procs::end_now();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_folder_in_a_distro_opens_that_distros_shell_at_its_own_path() {
        let (environment, cwd) = place_of(Path::new(r"\\wsl.localhost\Ubuntu-24.04\home\me\code"));
        assert_eq!(environment.name(), "wsl:Ubuntu-24.04");
        assert_eq!(cwd, "/home/me/code");
        let (environment, cwd) = place_of(Path::new(r"\\wsl$\arch"));
        assert_eq!(
            (environment.name().as_str(), cwd.as_str()),
            ("wsl:arch", "/")
        );
        let (environment, cwd) = place_of(Path::new("/home/me/code"));
        assert_eq!(
            (environment.name().as_str(), cwd.as_str()),
            ("native", "/home/me/code")
        );
    }

    #[test]
    #[cfg(not(windows))]
    fn a_shell_started_from_an_appimage_reads_none_of_the_images_files() {
        let vars = [
            ("HOME", "/home/me"),
            ("APPDIR", "/tmp/.mount_int1"),
            ("GTK_PATH", "/tmp/.mount_int1/usr/lib/gtk-3.0"),
            (
                "XDG_DATA_DIRS",
                "/tmp/.mount_int1/usr/share:/usr/local/share:/usr/share",
            ),
            ("PATH", "/usr/local/bin:/usr/bin"),
        ]
        .map(|(name, value)| (OsString::from(name), OsString::from(value)));
        let mut changed = outside_the_image(vars, Path::new("/tmp/.mount_int1"));
        changed.sort();
        assert_eq!(
            changed,
            [
                ("APPDIR".into(), None),
                ("GTK_PATH".into(), None),
                (
                    "XDG_DATA_DIRS".into(),
                    Some("/usr/local/share:/usr/share".into())
                ),
            ]
        );
    }

    #[test]
    fn a_terminals_name_is_the_editors_and_nothing_a_path_could_hide_in() {
        assert!(a_name("web-1a2b3c4d"));
        assert!(!a_name(""));
        assert!(!a_name("../x"));
        assert!(!a_name(&"x".repeat(65)));
    }

    #[test]
    fn what_a_page_says_reads_as_the_editors_terminal_protocol() {
        let said = |json: &str| serde_json::from_str::<Said>(json);
        assert!(
            matches!(said(r#"{"type":"input","data":"ls\r"}"#), Ok(Said::Input { data }) if data == "ls\r")
        );
        assert!(matches!(
            said(r#"{"type":"resize","cols":120,"rows":40}"#),
            Ok(Said::Resize {
                cols: 120,
                rows: 40
            })
        ));
        assert!(matches!(said(r#"{"type":"away"}"#), Ok(Said::Away)));
        assert!(matches!(said(r#"{"type":"kill"}"#), Ok(Said::Kill)));
        assert_eq!(
            serde_json::to_string(&Told::Exit {
                code: 0,
                reason: None
            })
            .unwrap(),
            r#"{"type":"exit","code":0}"#
        );
        assert_eq!(
            serde_json::to_string(&Told::Foreground { command: None }).unwrap(),
            r#"{"type":"foreground"}"#
        );
    }
}
