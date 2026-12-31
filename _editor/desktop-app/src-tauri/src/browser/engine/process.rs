//! THE PROGRAM THE BROWSER'S WINDOWS ARE IN: started with the first of them and ended with the app. Where it does not come
//! up, the browser is the system engine's for the rest of this run.

use super::super::{blocker, Browser};
use super::container;
use super::openh264;
use super::protected;
use super::supply::{self, Supply};
use super::usage;
use intentic_browser_wire::{read, write, Order, Word, SPEAKS};
use std::ffi::{OsStr, OsString};
use std::io;
use std::os::fd::OwnedFd;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Condvar, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

/// How long it has to come up before the system's engine is taken in its place, for the rest of the run. One that ends is
/// heard of at once, so this is for one that is only slow. From a disk of 60 reads a second it took up to 41 s
/// (2026-12-30). Given 15, the person had the other engine, without the sign-ins this one keeps, and the app took 650 MB
/// instead of 230. An update of Intentic OS waits two minutes for a window (base/verdict.blood), which is to be there by
/// then either way.
const COMES_UP_WITHIN: Duration = Duration::from_secs(60);

/// How long one that is to begin again may take to end.
const MAKES_WAY_WITHIN: Duration = Duration::from_secs(15);

/// One that ends this soon would end again.
const SOON: Duration = Duration::from_secs(30);

type Out = Sender<(Order, Vec<u8>)>;

#[derive(Default)]
enum Run {
    #[default]
    Not,
    Starting(Out),
    Up(Out, Instant),
    /// There was no engine to start, which may come (supply.rs).
    Absent,
    /// It did not come up, or not for long.
    Failed,
    /// The app ends, and it is told to.
    Ending,
    /// It ends to begin again, with the windows it had.
    Again,
}

#[derive(Default)]
pub struct Process {
    run: Mutex<Run>,
    changed: Condvar,
    /// The system's number of it, where it is the app's own to start.
    number: AtomicU32,
}

impl Process {
    fn run(&self) -> MutexGuard<'_, Run> {
        self.run.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn is_running(&self) -> bool {
        matches!(*self.run(), Run::Up(..))
    }

    pub fn send(&self, order: Order, bytes: Vec<u8>) {
        if let Run::Starting(out) | Run::Up(out, _) = &*self.run() {
            // One that ended meanwhile is heard of by its reader.
            let _ = out.send((order, bytes));
        }
    }
}

const HOME: &str = "engine-profile";

/// Where the engine keeps what its pages keep. On Intentic OS that is only what the engine knows it by: the browser's own
/// account has it (container.rs).
pub fn home(app: &AppHandle) -> PathBuf {
    app.state::<Browser>().folder.join(HOME)
}

/// The same, by where the system's engine keeps it. Pure.
pub fn beside(profile: &Path) -> PathBuf {
    profile.with_file_name(HOME)
}

fn supplied(app: &AppHandle) -> Option<Supply> {
    // The app's page of its window is served out of its bundle, which one on the dev server has none of.
    app.asset_resolver().get(super::window::PAGE.into())?;
    supply::fetch(app);
    supply::found(app)
}

pub fn is_up(app: &AppHandle) -> bool {
    let browser = app.state::<Browser>();
    let process = &browser.engine.process;
    // One that came meanwhile is taken up by the first window after all of the system's engine's have closed: a tab goes
    // from window to window, and not from engine to engine.
    let is_only = browser.hosts().len() <= 1;
    let is_ending = |run: &mut Run| matches!(run, Run::Again);
    let (mut run, _) = process
        .changed
        .wait_timeout_while(process.run(), MAKES_WAY_WITHIN, is_ending)
        .unwrap_or_else(PoisonError::into_inner);
    if matches!(*run, Run::Not) || (is_only && matches!(*run, Run::Absent)) {
        *run = match supplied(app) {
            None => Run::Absent,
            Some(supply) => match start(app, &supply) {
                Ok(out) => Run::Starting(out),
                Err(error) => {
                    eprintln!("intentic: the browser's engine did not start: {error}");
                    Run::Failed
                }
            },
        };
    }
    let is_starting = |run: &mut Run| matches!(run, Run::Starting(_));
    let (mut run, waited) = process
        .changed
        .wait_timeout_while(run, COMES_UP_WITHIN, is_starting)
        .unwrap_or_else(PoisonError::into_inner);
    if waited.timed_out() && matches!(*run, Run::Starting(_)) {
        eprintln!("intentic: the browser's engine did not come up");
        // Its socket goes with this, and it with that.
        *run = Run::Failed;
    }
    matches!(*run, Run::Up(..))
}

/// Where a program's libraries are looked for before the system's folders: how the engine's own, which is one, is found.
const LIBRARIES: &str = "LD_LIBRARY_PATH";

fn before(engine: &Path, libraries: Option<&OsStr>) -> OsString {
    let mut all = engine.as_os_str().to_owned();
    if let Some(libraries) = libraries.filter(|libraries| !libraries.is_empty()) {
        all.push(":");
        all.push(libraries);
    }
    all
}

/// The name its windows go by in the system: the app's own (../main.desktop `StartupWMClass`), so they are under its icon
/// in a dock, and one apart on Intentic OS, whose rules tell them from the app's.
fn class() -> &'static str {
    if crate::machine::kiosk() {
        super::CLASS
    } else {
        "intentic-desktop"
    }
}

/// The program as any other of the person's.
fn outside(
    app: &AppHandle,
    supply: &Supply,
    wire: OwnedFd,
    ciscos: Option<PathBuf>,
) -> io::Result<Child> {
    let home = home(app);
    std::fs::create_dir_all(&home)?;
    let mut held = OsString::from("--home=");
    held.push(&home);
    let mut command = Command::new(&supply.program);
    let mut libraries = std::env::var_os(LIBRARIES);
    if let Some(image) = std::env::var_os("APPDIR").filter(|dir| !dir.is_empty()) {
        let vars = crate::terminals::outside_the_image(std::env::vars_os(), Path::new(&image));
        for (name, value) in vars {
            if name == LIBRARIES {
                libraries.clone_from(&value);
            }
            match value {
                Some(value) => command.env(name, value),
                None => command.env_remove(name),
            };
        }
    }
    command
        .env(LIBRARIES, before(&supply.engine, libraries.as_deref()))
        .envs(ciscos.map(|file| (openh264::LIBRARY, file)))
        .arg("--wire=0")
        .arg(held)
        .arg(format!("--name={}", class()))
        .stdin(Stdio::from(wire))
        .stdout(Stdio::null())
        .spawn()
}

/// The program that runs, and who is asked how it ended.
enum Runs {
    Ours(Child),
    TheSystems(container::Running),
}

impl Runs {
    fn wait(self) -> io::Result<Option<i32>> {
        match self {
            Runs::Ours(mut child) => child.wait().map(|status| status.code()),
            Runs::TheSystems(running) => running.wait().map(Some),
        }
    }
}

fn start(app: &AppHandle, supply: &Supply) -> io::Result<Out> {
    supply::tidy(app, &supply.engine);
    let ciscos = openh264::begins(app, &supply.engine);
    protected::begins(app);
    let (ours, theirs) = UnixStream::pair()?;
    // Its end of the socket is its own alone, or nobody would hear it end.
    let theirs = OwnedFd::from(theirs);
    let runs = if container::is_wanted() {
        Runs::TheSystems(container::start(app, theirs, ciscos.as_deref())?)
    } else {
        let child = outside(app, supply, theirs, ciscos)?;
        let process = &app.state::<Browser>().inner().engine.process;
        process.number.store(child.id(), Ordering::Relaxed);
        Runs::Ours(child)
    };
    let (out, orders) = channel::<(Order, Vec<u8>)>();
    let mut to = ours.try_clone()?;
    std::thread::spawn(move || {
        for (order, bytes) in orders {
            let sent = serde_json::to_vec(&order)
                .map_err(io::Error::from)
                .and_then(|line| write(&mut to, &line, &bytes));
            if sent.is_err() {
                break;
            }
        }
        let _ = to.shutdown(std::net::Shutdown::Both);
    });
    let app = app.clone();
    std::thread::spawn(move || {
        let mut from = ours;
        while let Ok(Some((line, bytes))) = read(&mut from) {
            match serde_json::from_slice::<Word>(&line) {
                Ok(word) => super::heard(&app, word, bytes),
                Err(error) => {
                    eprintln!("intentic: the browser's engine said nothing known: {error}")
                }
            }
        }
        drop(from);
        let ended = runs.wait();
        eprintln!("intentic: the browser's engine ended: {ended:?}");
        came_down(&app);
    });
    Ok(out)
}

/// Every process of the engine's.
pub fn numbers(app: &AppHandle) -> Vec<u32> {
    if container::is_wanted() {
        return container::processes();
    }
    let process = &app.state::<Browser>().inner().engine.process;
    match process.number.load(Ordering::Relaxed) {
        0 => Vec::new(),
        number => usage::under(number),
    }
}

pub fn came_up(app: &AppHandle, chromium: &str, speaks: u32) {
    let browser = app.state::<Browser>();
    let process = &browser.engine.process;
    if speaks != SPEAKS {
        eprintln!("intentic: the browser's engine is made for another version of the app");
        // Its socket goes with this, and it with that.
        *process.run() = Run::Failed;
        return process.changed.notify_all();
    }
    println!("intentic: the browser's engine is up, on Chromium {chromium}");
    {
        let mut run = process.run();
        if let Run::Starting(out) = &*run {
            *run = Run::Up(out.clone(), Instant::now());
        }
    }
    process.changed.notify_all();
    super::window::tell_keys(app);
    super::window::tell_shades(app);
    super::tell_blocker(app);
    usage::begins(app);
}

/// It ended, and every window with it. One that had been up a while is started again by the windows that come back.
fn came_down(app: &AppHandle) {
    usage::ends(app);
    let browser = app.state::<Browser>();
    let process = &browser.engine.process;
    let is_wanted = {
        let mut run = process.run();
        let is_wanted = !matches!(*run, Run::Ending);
        *run = match &*run {
            Run::Up(_, since) if since.elapsed() > SOON => Run::Not,
            Run::Again => Run::Not,
            _ => Run::Failed,
        };
        is_wanted
    };
    process.changed.notify_all();
    if !is_wanted {
        return;
    }
    browser.engine.pages().clear();
    blocker::redrawn(app);
    let lost: Vec<String> = browser
        .engine
        .windows()
        .drain()
        .map(|(label, _)| label)
        .collect();
    if !lost.is_empty() {
        super::super::came_down(app, &lost);
    }
}

/// It ends, and begins again with the windows that come back: what it only takes up as it starts is there.
pub fn again(app: &AppHandle) {
    let process = &app.state::<Browser>().engine.process;
    process.send(Order::Quit, Vec::new());
    let mut run = process.run();
    if matches!(*run, Run::Up(..)) {
        *run = Run::Again;
    }
}

pub fn is_beginning_again(app: &AppHandle) -> bool {
    matches!(*app.state::<Browser>().engine.process.run(), Run::Again)
}

/// How long its pages may take to write down what they keep, as the app ends. It goes on without the app past that, but
/// one the app is started again beside finds its folder taken.
const ENDS_WITHIN: Duration = Duration::from_secs(4);

/// The app ends: so does it.
pub fn end(app: &AppHandle) {
    let browser = app.state::<Browser>();
    let process = &browser.engine.process;
    if !process.is_running() {
        return;
    }
    process.send(Order::Quit, Vec::new());
    usage::ends(app);
    let mut run = process.run();
    *run = Run::Ending;
    let is_ending = |run: &mut Run| matches!(run, Run::Ending);
    drop(
        process
            .changed
            .wait_timeout_while(run, ENDS_WITHIN, is_ending),
    );
}
