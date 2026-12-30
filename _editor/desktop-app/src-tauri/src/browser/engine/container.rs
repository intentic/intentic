//! THE BROWSER'S PROGRAM ON INTENTIC OS, where it is the system's to start (2026-12-29) and not the app's. There the browser
//! is the screen, and what it keeps are the person's sign-ins to everything: it has an account of its own, whose folder no
//! program of the person's can read. The system (`_hosts/os/base/browser.blood`) starts it in a container, from the image,
//! and says there what of the computer it sees. The app has a part of that ready, and asks:
//!
//! - one folder of the session, with a Wayland socket that shows it its own windows and no other (door.rs), the sound server
//!   at an address of its own (the image's pipewire-pulse.conf.d), and the session's bus through a proxy, for sharing the
//!   screen and for notifications ([`CALLS`]);
//! - two folders the app shares with it: what a page is given (picks.rs), and what it fetches, which the app puts among the
//!   downloads (fetches.rs). The network is the computer's: a tab on a file of this computer reads it from the app over the
//!   loopback (local/lent.rs).
//!
//! What it says is a stranger's word from then on: a file that is not among the downloads is lent to a tab only once the
//! person said so on a card the app draws itself ([`lets`]).
//!
//! Elsewhere the engine starts as any program of the person's does, as every browser there.

use super::super::Browser;
use super::door;
pub use super::door::ENGINE;
use super::{moved, process};
use crate::windows::ask_card::{self, Asks};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::File;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::os::fd::{AsRawFd, OwnedFd, RawFd};
use std::os::unix::fs::DirBuilderExt;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::Duration;
use tauri::{AppHandle, Manager};

/// Where the system is asked for it.
const SERVICE: &str = "/run/os/browser.sock";

/// The part of the session the system starts it in, and counts it by.
const PART: &str = "/sys/fs/cgroup/os/session/browser/cgroup.procs";

/// The folder of the session that is the container's, in the runtime's: the image's session makes it, for the sound server.
const SESSION: &str = "intentic-browser";

/// What the engine may ask of the session's bus: the screen shared as the person picks it, the light the session is in, and
/// notifications. The portal could also take a picture of the screen, or open a file, and is asked for neither.
const CALLS: [&str; 8] = [
    "--talk=org.freedesktop.Notifications",
    "--call=org.freedesktop.portal.Desktop=org.freedesktop.portal.ScreenCast.*@/org/freedesktop/portal/desktop",
    "--call=org.freedesktop.portal.Desktop=org.freedesktop.portal.Settings.*@/org/freedesktop/portal/desktop",
    "--call=org.freedesktop.portal.Desktop=org.freedesktop.DBus.Properties.*@/org/freedesktop/portal/desktop",
    "--call=org.freedesktop.portal.Desktop=org.freedesktop.portal.Session.*@/org/freedesktop/portal/desktop/session/*",
    "--call=org.freedesktop.portal.Desktop=org.freedesktop.portal.Request.*@/org/freedesktop/portal/desktop/request/*",
    "--broadcast=org.freedesktop.portal.Desktop=org.freedesktop.portal.*@/org/freedesktop/portal/desktop",
    "--broadcast=org.freedesktop.portal.Desktop=org.freedesktop.portal.*@/org/freedesktop/portal/desktop/*",
];

/// How long the bus's proxy may take to be there.
const READY_WITHIN: Duration = Duration::from_secs(5);

/// How long the system may take to start it. It does at once but for one time: what the browser kept while it was the
/// person's own program is brought to its account first.
const STARTS_WITHIN: Duration = Duration::from_secs(120);

/// Whether the engine runs in one, and its word is a stranger's.
pub fn is_wanted() -> bool {
    crate::machine::kiosk() && crate::machine::is_intentic_os()
}

/// What the system is asked for. The numbers are this process's descriptors, which it takes for itself.
#[derive(Serialize)]
struct Wanted<'a> {
    /// The engine's end of the socket the two speak through.
    wire: RawFd,
    session: RawFd,
    lent: RawFd,
    fetched: RawFd,
    /// Where the browser kept everything while it was the person's own program.
    was: Option<RawFd>,
    /// Cisco's decoder of H.264.
    plays: Option<RawFd>,
    /// The folder these are in, whose names the engine knows them by.
    folder: &'a Path,
    /// The state of what the app keeps (vault.rs). The browser does not start in another.
    state: &'a str,
    /// The app's surroundings: the system picks from them what the browser is told.
    vars: HashMap<String, String>,
}

#[derive(Debug, Default, PartialEq, Deserialize)]
#[serde(default)]
struct Said {
    up: bool,
    /// What the browser kept before is not needed any more.
    over: bool,
    ended: Option<i32>,
    there: bool,
    no: Option<String>,
}

fn said(from: &mut impl BufRead) -> io::Result<Said> {
    let mut line = String::new();
    from.read_line(&mut line)?;
    let said: Said = serde_json::from_str(&line)?;
    match said.no {
        Some(why) => Err(io::Error::other(why)),
        None => Ok(said),
    }
}

/// Asks the system, which answers a line at a time.
pub(super) fn ask(what: &impl Serialize) -> io::Result<BufReader<UnixStream>> {
    let mut line = serde_json::to_vec(what)?;
    line.push(b'\n');
    let mut system = UnixStream::connect(SERVICE)?;
    system.write_all(&line)?;
    Ok(BufReader::new(system))
}

/// Whether the browser there has what plays protected video. Never on the main thread.
pub fn has_widevine() -> bool {
    let asked = || {
        let mut system = ask(&serde_json::json!({ "asks": "widevine" }))?;
        system.get_ref().set_read_timeout(Some(READY_WITHIN))?;
        said(&mut system)
    };
    is_wanted() && asked().is_ok_and(|said| said.there)
}

/// The browser's program, as the system runs it.
pub struct Running {
    system: BufReader<UnixStream>,
    _door: OwnedFd,
    /// The proxy of the bus ends as this closes.
    _bus: UnixStream,
    proxy: Child,
}

impl Running {
    /// Waits until it has ended, and answers how.
    pub fn wait(mut self) -> io::Result<i32> {
        let ended = said(&mut self.system)?.ended;
        ended.ok_or_else(|| io::Error::other("the system did not say"))
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.proxy.kill();
        let _ = self.proxy.wait();
    }
}

/// Has the system start it, with `wire` to speak through and `ciscos` to play H.264 with.
pub fn start(app: &AppHandle, wire: OwnedFd, ciscos: Option<&Path>) -> io::Result<Running> {
    let browser = app.state::<Browser>();
    let state = browser.engine.state.as_deref();
    let state = state.ok_or_else(|| io::Error::other("which state it is in is not known"))?;
    let session = session()?;
    let (lent, fetched) = (lent(app), super::fetches::folder(app));
    // What an earlier run was lent no page has any more, and what it was fetching nobody waits for.
    app.state::<Browser>().engine.fetches().clear();
    // Where it leaves what lasts a moment.
    for folder in [&lent, &fetched, &session.join("tmp")] {
        let _ = std::fs::remove_dir_all(folder);
        std::fs::create_dir_all(folder)?;
    }
    let before = process::home(app);
    // Not for certain is an error: one that is there and is not brought along would be deleted as if it was.
    let was = match File::open(&before) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => None,
        was => Some(was?),
    };
    if was.is_some() {
        moved::along(app, &before);
    }
    let folder = before
        .parent()
        .ok_or_else(|| io::Error::other("the browser has no folder"))?;
    let (door, (proxy, bus)) = (
        door::open(&session.join("wayland-0"))?,
        bus(&session.join("bus"))?,
    );
    let [session, lent, fetched] =
        [&session, &lent, &fetched].map(|folder| File::open(folder).map(OwnedFd::from));
    let (session, lent, fetched) = (session?, lent?, fetched?);
    let ciscos = ciscos.map(File::open).transpose()?;
    let system = ask(&Wanted {
        wire: wire.as_raw_fd(),
        session: session.as_raw_fd(),
        lent: lent.as_raw_fd(),
        fetched: fetched.as_raw_fd(),
        was: was.as_ref().map(AsRawFd::as_raw_fd),
        plays: ciscos.as_ref().map(AsRawFd::as_raw_fd),
        folder,
        state,
        vars: std::env::vars_os()
            .filter_map(|(name, value)| Some((name.into_string().ok()?, value.into_string().ok()?)))
            .collect(),
    })?;
    let mut running = Running {
        system,
        _door: door,
        _bus: bus,
        proxy,
    };
    running
        .system
        .get_ref()
        .set_read_timeout(Some(STARTS_WITHIN))?;
    let is_over = said(&mut running.system)?.over;
    running.system.get_ref().set_read_timeout(None)?;
    if is_over {
        std::thread::spawn(move || std::fs::remove_dir_all(before));
    }
    Ok(running)
}

/// Every process of the browser's, by the numbers the app knows them by.
pub fn processes() -> Vec<u32> {
    let said = std::fs::read_to_string(PART).unwrap_or_default();
    said.lines().filter_map(|line| line.parse().ok()).collect()
}

/// Its folder of the session.
fn session() -> io::Result<PathBuf> {
    let runtime = std::env::var_os("XDG_RUNTIME_DIR")
        .ok_or_else(|| io::Error::other("this session has no folder of its own"))?;
    let session = PathBuf::from(runtime).join(SESSION);
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&session)?;
    Ok(session)
}

/// Where what the person picks for a page from elsewhere is put (picks.rs).
pub fn lent(app: &AppHandle) -> PathBuf {
    app.state::<Browser>().folder.join("engine-lent")
}

/// The proxy the engine speaks to the session's bus through at `at`, once it is there.
fn bus(at: &Path) -> io::Result<(Child, UnixStream)> {
    let theirs = std::env::var_os("DBUS_SESSION_BUS_ADDRESS")
        .ok_or_else(|| io::Error::other("this session has no bus"))?;
    let (mut ours, ready) = UnixStream::pair()?;
    let mut proxy = Command::new("xdg-dbus-proxy")
        .arg("--fd=0")
        .arg(theirs)
        .arg(at)
        .arg("--filter")
        .args(CALLS)
        .stdin(Stdio::from(OwnedFd::from(ready)))
        .stdout(Stdio::null())
        .spawn()?;
    ours.set_read_timeout(Some(READY_WITHIN))?;
    if let Err(error) = ours.read_exact(&mut [0]) {
        let _ = proxy.kill();
        let _ = proxy.wait();
        return Err(io::Error::other(format!("the bus's proxy: {error}")));
    }
    Ok((proxy, ours))
}

/// Whether what is at `path` may be shown to the engine: it is among the downloads, most of which it brought, the person let
/// it already, or they do now, on a card of the app's own. Takes as long as they do. Never on the main thread.
pub fn lets(app: &AppHandle, path: &Path) -> bool {
    if !is_wanted() {
        return true;
    }
    let Ok(path) = path.canonicalize() else {
        // Nothing is there to show, which the tab says itself.
        return true;
    };
    let is_in = |folder: &PathBuf| {
        folder
            .canonicalize()
            .is_ok_and(|folder| path.starts_with(folder))
    };
    let engine = &app.state::<Browser>().engine;
    let is_downloaded = [false, true]
        .into_iter()
        .filter_map(|private| super::super::downloads::folder(app, private))
        .any(|folder| is_in(&folder));
    if is_downloaded || engine.let_in().iter().any(is_in) {
        return true;
    }
    let is_folder = path.is_dir();
    let shown = path.to_string_lossy().into_owned();
    let yes = ask_card::ask(
        app,
        &Asks::Open {
            path: shown,
            is_folder,
        },
    );
    if yes {
        engine.let_in().push(path);
    }
    yes
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_the_system_says_is_heard_a_line_at_a_time() {
        let mut all =
            BufReader::new(&b"{\"up\":true,\"over\":true}\n{\"ended\":0}\n{\"no\":\"why\"}\n"[..]);
        let up = Said {
            up: true,
            over: true,
            ..Said::default()
        };
        assert_eq!(said(&mut all).unwrap(), up);
        assert_eq!(said(&mut all).unwrap().ended, Some(0));
        assert_eq!(said(&mut all).unwrap_err().to_string(), "why");
        // One that ends without a word did not start it.
        assert!(said(&mut all).is_err());
    }

    /// The portal can take a picture of the whole screen, and answers a program that is in no container of Flatpak's at once.
    #[test]
    fn the_bus_is_asked_for_no_picture_of_the_screen_and_no_file() {
        assert!(!CALLS.contains(&"--talk=org.freedesktop.portal.Desktop"));
        for never in [
            "Screenshot",
            "RemoteDesktop",
            "FileChooser",
            "OpenURI",
            "impl.",
        ] {
            assert!(!CALLS.iter().any(|rule| rule.contains(never)), "{never}");
        }
    }
}
