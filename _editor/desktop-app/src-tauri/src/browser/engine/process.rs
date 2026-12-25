//! THE PROGRAM THE BROWSER'S WINDOWS ARE IN: started with the first of them and ended with the app. Where it is not there,
//! or does not come up, the browser is the system engine's for the rest of this run.

use super::super::{blocker, identity, Browser};
use intentic_browser_wire::{read, write, Order, Word, SPEAKS};
use std::ffi::OsString;
use std::io;
use std::os::fd::OwnedFd;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Condvar, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

/// The engine's folder among the app's own files, the one a system has it in, and the program in either.
const FOLDER: &str = "browser-engine";
const SYSTEM: &str = "/usr/lib/intentic-browser";
const PROGRAM: &str = "intentic-browser";

/// The program of another build of it, for whoever works on one.
const ELSEWHERE: &str = "INTENTIC_BROWSER_ENGINE";

/// How long it has to come up before the system's engine is taken in its place.
const COMES_UP_WITHIN: Duration = Duration::from_secs(15);

/// One that ends this soon would end again.
const SOON: Duration = Duration::from_secs(30);

type Out = Sender<(Order, Vec<u8>)>;

#[derive(Default)]
enum Run {
    #[default]
    Not,
    Starting(Out),
    Up(Out, Instant),
    /// It did not come up, or not for long.
    Failed,
    /// The app ends, and it is told to.
    Ending,
}

#[derive(Default)]
pub struct Process {
    run: Mutex<Run>,
    /// The system's number for the one started last.
    pid: AtomicU32,
    changed: Condvar,
}

impl Process {
    fn run(&self) -> MutexGuard<'_, Run> {
        self.run.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn pid(&self) -> u32 {
        self.pid.load(Ordering::Relaxed)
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

fn program(app: &AppHandle) -> Option<PathBuf> {
    let program = std::env::var_os(ELSEWHERE).map(PathBuf::from).or_else(|| {
        let own = app.path().resource_dir().ok().map(|dir| dir.join(FOLDER));
        let folders = own.into_iter().chain([PathBuf::from(SYSTEM)]);
        folders
            .map(|folder| folder.join(PROGRAM))
            .find(|program| program.is_file())
    })?;
    if !program.is_file() {
        eprintln!(
            "intentic: {ELSEWHERE} names no program: {}",
            program.display()
        );
    }
    // The app's page of its window is served out of its bundle, which one on the dev server has none of.
    let has_page = || {
        app.asset_resolver()
            .get(super::window::PAGE.into())
            .is_some()
    };
    (program.is_file() && has_page()).then_some(program)
}

pub fn is_up(app: &AppHandle) -> bool {
    let browser = app.state::<Browser>();
    let process = &browser.engine.process;
    let mut run = process.run();
    if matches!(*run, Run::Not) {
        *run = match program(app) {
            None => Run::Failed,
            Some(program) => match start(app, &program) {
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

fn start(app: &AppHandle, program: &Path) -> io::Result<Out> {
    let home = app
        .state::<Browser>()
        .profile
        .with_file_name("engine-profile");
    std::fs::create_dir_all(&home)?;
    let (ours, theirs) = UnixStream::pair()?;
    let mut held = OsString::from("--home=");
    held.push(&home);
    let mut command = Command::new(program);
    command
        .arg("--wire=0")
        .arg(held)
        .arg(format!("--name={}", identity::CLASS))
        .stdin(Stdio::from(OwnedFd::from(theirs)))
        .stdout(Stdio::null());
    if let Some(image) = std::env::var_os("APPDIR").filter(|dir| !dir.is_empty()) {
        let vars = crate::terminals::outside_the_image(std::env::vars_os(), Path::new(&image));
        for (name, value) in vars {
            match value {
                Some(value) => command.env(name, value),
                None => command.env_remove(name),
            };
        }
    }
    let mut child = command.spawn()?;
    let browser = app.state::<Browser>();
    browser
        .engine
        .process
        .pid
        .store(child.id(), Ordering::Relaxed);
    // Its end of the socket is its own alone, or nobody would hear it end.
    drop(command);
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
        let ended = child.wait();
        eprintln!("intentic: the browser's engine ended: {ended:?}");
        came_down(&app);
    });
    Ok(out)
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
    super::tell_blocker(app);
}

/// It ended, and every window with it. One that had been up a while is started again by the windows that come back.
fn came_down(app: &AppHandle) {
    let browser = app.state::<Browser>();
    let process = &browser.engine.process;
    let is_wanted = {
        let mut run = process.run();
        let is_wanted = !matches!(*run, Run::Ending);
        *run = match &*run {
            Run::Up(_, since) if since.elapsed() > SOON => Run::Not,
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
    let mut run = process.run();
    *run = Run::Ending;
    let is_ending = |run: &mut Run| matches!(run, Run::Ending);
    drop(
        process
            .changed
            .wait_timeout_while(run, ENDS_WITHIN, is_ending),
    );
}
