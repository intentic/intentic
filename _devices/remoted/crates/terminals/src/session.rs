//! One terminal: its program on a pseudo-terminal (ConPTY on Windows, openpty elsewhere), the screen kept of it,
//! and the hub every viewer's socket is seated at. The hub is one task, so a viewer's snapshot is cut exactly where its
//! live output resumes: nothing the program wrote is in both, and nothing in neither.
//!
//! The grid is netd's rule: the smallest columns and rows across the viewers that show the terminal and may type in it,
//! recomputed on join, resize, `away` and leave, and applied to the pseudo-terminal only when it changes. A read-only
//! viewer is drawn the grid and bounds nothing, as castd ignores a read-only viewer's resize.
//!
//! Where what runs in front can be read (Linux and Windows, [`crate::procs`]), the hub says what runs in front of the
//! shell: looked at shortly after output arrives and every second while anyone watches, sent to every viewer when it
//! changes and to each as it joins. A force quit SIGKILLs that group and what it started; a terminal ended (deleted,
//! switched off, its server stopping) has every process of its shell's session SIGTERMed, and SIGKILLed 3 s later.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use portable_pty::{ChildKiller, MasterPty, PtySize};
use tokio::sync::{mpsc, oneshot};

use crate::outbox::Outbox;
use crate::procs;
use crate::screen::Screen;
use crate::shell::Launch;

// What the reader thread hands the hub at once.
const READ_CHUNK: usize = 64 * 1024;

// Chunks in flight from the reader to the hub; past it the reader waits, and so does the program's output.
const READ_QUEUE: usize = 64;

// After the program exits, output still on its way is waited for until the pseudo-terminal goes quiet this long...
const DRAIN_QUIET: Duration = Duration::from_millis(200);

// ...and no longer than this in all: on Windows the reader only ends once the pseudo-console is closed.
const DRAIN_MAX: Duration = Duration::from_secs(2);

// What runs in front is looked at this long after output arrives (a command starting echoes its line, one ending prints
// the prompt; the shell hands the terminal over around both), at most once per this long however much flows...
const FOREGROUND_AFTER_OUTPUT: Duration = Duration::from_millis(100);

// ...and this often while anyone watches, for a program that starts or ends without a word.
const FOREGROUND_EVERY: Duration = Duration::from_secs(1);

/// The most columns and rows a terminal has, whatever a viewer says its window holds: a screen takes memory for each cell.
/// The contract's own limit is this one (`RemoteOpenTerminalInputSchema`).
pub const MOST_CELLS: u16 = 1000;

/// Past this much waiting for the program to read, it is given no more: neither what is typed nor answers to what it asks.
/// What is typed at once is taken as a whole.
pub const INPUT_HIGH: usize = 1024 * 1024;

fn within(cells: u16) -> u16 {
    cells.clamp(1, MOST_CELLS)
}

/// What a terminal is, as `GET /terminals` lists it.
pub struct Info {
    pub session: String,
    pub environment: String,
    pub created_at: u64,
    pub title: Mutex<String>,
    /// What runs in front of the shell, as viewers were last told; none at its prompt and where it cannot be read.
    pub front: Mutex<Option<String>>,
    // Its shell's process, where the system says.
    shell: Option<u32>,
    pub viewers: AtomicUsize,
}

enum Command {
    Join {
        viewer: u64,
        outbox: Arc<Outbox>,
        cols: u16,
        rows: u16,
        shown: bool,
        read_only: bool,
    },
    Leave {
        viewer: u64,
    },
    Input(Vec<u8>),
    /// Force quit what runs in front.
    Kill,
    Resize {
        viewer: u64,
        cols: u16,
        rows: u16,
    },
    Away {
        viewer: u64,
    },
    Resync {
        viewer: u64,
    },
    End {
        reason: String,
    },
}

/// A running terminal.
pub struct Session {
    pub info: Arc<Info>,
    commands: mpsc::UnboundedSender<Command>,
    waiting: Waiting,
}

/// One viewer's seat at a terminal; dropping it leaves.
pub struct Seat {
    pub outbox: Arc<Outbox>,
    controls: Controls,
}

/// What a viewer's reader sends its terminal: keystrokes and sizes.
#[derive(Clone)]
pub struct Controls {
    viewer: u64,
    commands: mpsc::UnboundedSender<Command>,
    waiting: Waiting,
}

// How many bytes wait for the program to read them.
#[derive(Clone, Default)]
struct Waiting(Arc<AtomicUsize>);

impl Waiting {
    // Whether there is room for `count` more, which are counted if so.
    fn takes(&self, count: usize) -> bool {
        let has_room = self.0.load(Ordering::Relaxed) < INPUT_HIGH;
        if has_room {
            self.0.fetch_add(count, Ordering::Relaxed);
        }
        has_room
    }

    fn read(&self, count: usize) {
        self.0.fetch_sub(count, Ordering::Relaxed);
    }
}

impl Controls {
    /// Types for the program; nothing while it has left [`INPUT_HIGH`] unread.
    pub fn input(&self, bytes: Vec<u8>) {
        if self.waiting.takes(bytes.len()) {
            let _ = self.commands.send(Command::Input(bytes));
        }
    }

    /// Force quit: SIGKILL to what runs in front and what it started, the shell spared; nothing at the prompt, nor where
    /// the foreground cannot be read.
    pub fn kill(&self) {
        let _ = self.commands.send(Command::Kill);
    }

    pub fn resize(&self, cols: u16, rows: u16) {
        let _ = self.commands.send(Command::Resize {
            viewer: self.viewer,
            cols,
            rows,
        });
    }

    pub fn away(&self) {
        let _ = self.commands.send(Command::Away {
            viewer: self.viewer,
        });
    }
}

impl Seat {
    pub fn controls(&self) -> Controls {
        self.controls.clone()
    }

    pub fn resync(&self) {
        let _ = self.controls.commands.send(Command::Resync {
            viewer: self.controls.viewer,
        });
    }
}

impl Drop for Seat {
    fn drop(&mut self) {
        let _ = self.controls.commands.send(Command::Leave {
            viewer: self.controls.viewer,
        });
    }
}

/// How a terminal ended, for its viewers' `exit` message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ended {
    pub code: i32,
    pub reason: Option<String>,
}

impl Session {
    /// Starts `launch` on a pseudo-terminal of `cols` x `rows`, up to [`MOST_CELLS`] each; `ended` is called once, as the
    /// terminal ends.
    pub fn start(
        session: String,
        environment: String,
        mut launch: Launch,
        cols: u16,
        rows: u16,
        ended: impl FnOnce(Ended) + Send + 'static,
    ) -> anyhow::Result<Arc<Self>> {
        #[cfg(windows)]
        spare_the_current_folder();
        let (cols, rows) = (within(cols), within(rows));
        let size = PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        };
        let pair = portable_pty::native_pty_system().openpty(size)?;
        crate::shell::named(&mut launch.command, &session);
        let mut child = pair.slave.spawn_command(launch.command)?;
        // The program holds its own end now; ours closing is what tells a Unix reader the program is gone.
        drop(pair.slave);
        let killer = child.clone_killer();
        // A session leader (portable-pty's child calls setsid), so also its session's id.
        let shell = child.process_id();
        let reader = pair.master.try_clone_reader()?;
        let writer = pair.master.take_writer()?;

        let (output, chunks) = mpsc::channel(READ_QUEUE);
        std::thread::Builder::new()
            .name(format!("pty-read-{session}"))
            .spawn(move || read_into(reader, output))?;
        let waiting = Waiting::default();
        let (writes, pending) = std::sync::mpsc::channel::<Vec<u8>>();
        let written = waiting.clone();
        std::thread::Builder::new()
            .name(format!("pty-write-{session}"))
            .spawn(move || write_from(writer, pending, &written))?;
        let (exited, exit) = oneshot::channel();
        std::thread::Builder::new()
            .name(format!("pty-wait-{session}"))
            .spawn(move || {
                let code = match child.wait() {
                    Ok(status) => i32::try_from(status.exit_code()).unwrap_or(i32::MAX),
                    Err(_) => -1,
                };
                let _ = exited.send(code);
            })?;

        let info = Arc::new(Info {
            session,
            environment,
            created_at: crate::now_ms(),
            title: Mutex::new(launch.title),
            front: Mutex::new(None),
            shell,
            viewers: AtomicUsize::new(0),
        });
        let (commands, queue) = mpsc::unbounded_channel();
        let hub = Hub {
            screen: Screen::new(cols, rows),
            master: Some(pair.master),
            writes,
            waiting: waiting.clone(),
            viewers: HashMap::new(),
            grid: (cols, rows),
            info: info.clone(),
            shell,
            front: Front::default(),
            ending: false,
        };
        tokio::spawn(hub.run(queue, chunks, exit, killer, ended));
        Ok(Arc::new(Self {
            info,
            commands,
            waiting,
        }))
    }

    /// Seats a viewer: it is drawn the screen as it stands, then everything after. `shown` false for a socket opened out
    /// of sight (`away=1`).
    pub fn join(&self, viewer: u64, cols: u16, rows: u16, shown: bool, read_only: bool) -> Seat {
        let outbox = Arc::new(Outbox::default());
        let _ = self.commands.send(Command::Join {
            viewer,
            outbox: outbox.clone(),
            cols,
            rows,
            shown,
            read_only,
        });
        Seat {
            outbox,
            controls: Controls {
                viewer,
                commands: self.commands.clone(),
                waiting: self.waiting.clone(),
            },
        }
    }

    /// Whether its shell runs something now, watched or not. A distro's shell on Windows says nothing here
    /// (`consoles::busy_in` asks its distro).
    pub fn busy(&self) -> bool {
        self.info.shell.is_some_and(procs::busy)
    }

    /// Ends the program, and with it the terminal; its viewers are told `reason`.
    pub fn end(&self, reason: &str) {
        let _ = self.commands.send(Command::End {
            reason: reason.to_owned(),
        });
    }
}

fn read_into(mut reader: Box<dyn Read + Send>, output: mpsc::Sender<Vec<u8>>) {
    let mut buffer = vec![0_u8; READ_CHUNK];
    loop {
        match reader.read(&mut buffer) {
            Ok(0) | Err(_) => return,
            Ok(read) => {
                if output.blocking_send(buffer[..read].to_vec()).is_err() {
                    return;
                }
            }
        }
    }
}

fn write_from(
    mut writer: Box<dyn Write + Send>,
    pending: std::sync::mpsc::Receiver<Vec<u8>>,
    waiting: &Waiting,
) {
    while let Ok(bytes) = pending.recv() {
        let wrote = writer.write_all(&bytes).and_then(|()| writer.flush());
        waiting.read(bytes.len());
        if wrote.is_err() {
            return;
        }
    }
}

// portable-pty prefers a conpty.dll it finds by that name alone, and Windows looks for one in the folder the app was
// started in too: a folder somebody was sent must not bring its own.
#[cfg(windows)]
fn spare_the_current_folder() {
    // SAFETY: an empty name, which takes the current folder out of where libraries are looked for.
    unsafe {
        windows_sys::Win32::System::LibraryLoader::SetDllDirectoryW([0u16].as_ptr());
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Viewport {
    cols: u16,
    rows: u16,
    shown: bool,
}

struct Viewer {
    outbox: Arc<Outbox>,
    // None for a read-only viewer: it bounds nothing.
    viewport: Option<Viewport>,
}

// What runs in front, as viewers were last told, and when it is looked at next.
struct Front {
    shown: Option<String>,
    looked: tokio::time::Instant,
    soon: Option<tokio::time::Instant>,
}

impl Default for Front {
    fn default() -> Self {
        Self {
            shown: None,
            looked: tokio::time::Instant::now(),
            soon: None,
        }
    }
}

impl Front {
    fn next(&self) -> tokio::time::Instant {
        self.soon.unwrap_or(self.looked + FOREGROUND_EVERY)
    }

    // Once set, it holds until the look: output flowing looks once per FOREGROUND_AFTER_OUTPUT.
    fn look_soon(&mut self) {
        self.soon
            .get_or_insert_with(|| tokio::time::Instant::now() + FOREGROUND_AFTER_OUTPUT);
    }
}

struct Hub {
    screen: Screen,
    master: Option<Box<dyn MasterPty + Send>>,
    writes: std::sync::mpsc::Sender<Vec<u8>>,
    waiting: Waiting,
    viewers: HashMap<u64, Viewer>,
    grid: (u16, u16),
    info: Arc<Info>,
    shell: Option<u32>,
    front: Front,
    // Whether the shell's session is being ended already.
    ending: bool,
}

impl Hub {
    async fn run(
        mut self,
        mut queue: mpsc::UnboundedReceiver<Command>,
        mut chunks: mpsc::Receiver<Vec<u8>>,
        mut exit: oneshot::Receiver<i32>,
        killer: Box<dyn ChildKiller + Send + Sync>,
        ended: impl FnOnce(Ended) + Send + 'static,
    ) {
        let mut killer = killer;
        let mut reason: Option<String> = None;
        let mut code: Option<i32> = None;
        let mut reading = true;
        let mut quiet_until = tokio::time::Instant::now();
        let mut drain_until = tokio::time::Instant::now();
        loop {
            if code.is_some() && (!reading || tokio::time::Instant::now() >= drain_until) {
                break;
            }
            tokio::select! {
                chunk = chunks.recv(), if reading => match chunk {
                    Some(bytes) => {
                        self.output(&bytes);
                        quiet_until = tokio::time::Instant::now() + DRAIN_QUIET;
                        self.front.look_soon();
                    }
                    None => reading = false,
                },
                command = queue.recv() => match command {
                    Some(Command::End { reason: said }) => {
                        reason.get_or_insert(said);
                        // Once it is gone its number may be another process's.
                        if code.is_none() {
                            let _ = killer.kill();
                        }
                        self.end_session();
                    }
                    Some(command) => self.command(command),
                    // Every handle is gone (whoever serves it is ending): the program goes with it.
                    None => {
                        if code.is_none() {
                            let _ = killer.kill();
                        }
                        self.end_session();
                        reason.get_or_insert_with(|| "the terminal's own program stopped".to_owned());
                        break;
                    }
                },
                () = tokio::time::sleep_until(self.front.next()),
                    if procs::FOREGROUND && code.is_none() && !self.viewers.is_empty() =>
                {
                    self.look();
                },
                status = &mut exit, if code.is_none() => {
                    code = Some(status.unwrap_or(-1));
                    let now = tokio::time::Instant::now();
                    quiet_until = now + DRAIN_QUIET;
                    drain_until = now + DRAIN_MAX;
                },
                () = tokio::time::sleep_until(quiet_until.min(drain_until)), if code.is_some() => {
                    if tokio::time::Instant::now() >= quiet_until {
                        break;
                    }
                },
            }
        }
        let ending = Ended {
            code: code.unwrap_or(-1),
            reason,
        };
        for viewer in self.viewers.values() {
            viewer.outbox.end(ending.code, ending.reason.clone());
        }
        // Closing a pseudo-console waits on its host: off the runtime's threads.
        if let Some(master) = self.master.take() {
            tokio::task::spawn_blocking(move || drop(master));
        }
        ended(ending);
        // Viewers that join between the end and their socket's next look are told too.
        queue.close();
        while let Some(command) = queue.recv().await {
            if let Command::Join { outbox, .. } = command {
                outbox.end(-1, Some("this terminal has ended".to_owned()));
            }
        }
    }

    fn output(&mut self, bytes: &[u8]) {
        let (forwarded, replies) = self.screen.output(bytes);
        // A program that asks and asks and never reads gets no more answers.
        if !replies.is_empty() && self.waiting.takes(replies.len()) {
            let _ = self.writes.send(replies);
        }
        if let Some(title) = self.screen.title() {
            let mut held = self.info.title.lock().expect("title poisoned");
            if *held != title {
                title.clone_into(&mut held);
            }
        }
        if forwarded.is_empty() {
            return;
        }
        for viewer in self.viewers.values() {
            viewer.outbox.output(&forwarded);
        }
    }

    fn command(&mut self, command: Command) {
        match command {
            Command::Join {
                viewer,
                outbox,
                cols,
                rows,
                shown,
                read_only,
            } => {
                let viewport = (!read_only && cols > 0 && rows > 0).then_some(Viewport {
                    cols: within(cols),
                    rows: within(rows),
                    shown,
                });
                self.viewers.insert(
                    viewer,
                    Viewer {
                        outbox: outbox.clone(),
                        viewport,
                    },
                );
                self.info
                    .viewers
                    .store(self.viewers.len(), Ordering::Relaxed);
                self.reconcile_grid();
                outbox.grid(self.grid.0, self.grid.1);
                outbox.snapshot(&self.screen.snapshot());
                // What runs in front, after the screen: looked at afresh (nobody may have been watching), and told
                // to this viewer whether or not it changed.
                if procs::FOREGROUND && !self.look() {
                    outbox.foreground(self.front.shown.clone());
                }
            }
            Command::Leave { viewer } => {
                self.viewers.remove(&viewer);
                self.info
                    .viewers
                    .store(self.viewers.len(), Ordering::Relaxed);
                self.reconcile_grid();
            }
            Command::Input(bytes) => {
                if !bytes.is_empty() {
                    let _ = self.writes.send(bytes);
                }
            }
            Command::Kill => self.force_quit(),
            Command::Resize { viewer, cols, rows } => {
                if let Some(seated) = self.viewers.get_mut(&viewer)
                    && let Some(viewport) = seated.viewport.as_mut()
                    && cols > 0
                    && rows > 0
                {
                    *viewport = Viewport {
                        cols: within(cols),
                        rows: within(rows),
                        shown: true,
                    };
                    self.reconcile_grid();
                }
            }
            Command::Away { viewer } => {
                if let Some(viewport) = self
                    .viewers
                    .get_mut(&viewer)
                    .and_then(|seated| seated.viewport.as_mut())
                {
                    viewport.shown = false;
                    self.reconcile_grid();
                }
            }
            Command::Resync { viewer } => {
                if let Some(seated) = self.viewers.get(&viewer) {
                    seated.outbox.grid(self.grid.0, self.grid.1);
                    seated.outbox.snapshot(&self.screen.snapshot());
                }
            }
            Command::End { .. } => {}
        }
    }

    // Reads what runs in front and tells every viewer when it changed; whether it did.
    fn look(&mut self) -> bool {
        self.front.looked = tokio::time::Instant::now();
        self.front.soon = None;
        let Some(master) = &self.master else {
            return false;
        };
        let now = procs::in_front(master.as_ref(), self.shell)
            .map(|(_, name)| name)
            .filter(|name| !name.is_empty());
        if now == self.front.shown {
            return false;
        }
        self.front.shown.clone_from(&now);
        self.info
            .front
            .lock()
            .expect("front poisoned")
            .clone_from(&now);
        for viewer in self.viewers.values() {
            viewer.outbox.foreground(now.clone());
        }
        true
    }

    // SIGKILL to the foreground group and what it started, off the hub (it reads /proc); nothing at the prompt.
    fn force_quit(&mut self) {
        let (Some(master), Some(shell)) = (&self.master, self.shell) else {
            return;
        };
        let Some((group, name)) = procs::in_front(master.as_ref(), Some(shell)) else {
            return;
        };
        log::info!(
            "terminal {}: force quit {name} (group {group})",
            self.info.session
        );
        tokio::task::spawn_blocking(move || procs::force_quit(shell, group));
        // The prompt it comes back to is output, which looks again; this looks for a program that prints none.
        self.front.look_soon();
    }

    // Everything the shell started is told to go (SIGTERM, then SIGKILL), alongside the shell's own hangup.
    fn end_session(&mut self) {
        if !self.ending {
            self.ending = true;
            procs::end_session(self.shell);
        }
    }

    // Per-axis minima over the viewers in sight that may type; with none in sight the grid stays where it is.
    fn reconcile_grid(&mut self) {
        let Some(grid) = self
            .viewers
            .values()
            .filter_map(|viewer| viewer.viewport)
            .filter(|viewport| viewport.shown)
            .map(|viewport| (viewport.cols, viewport.rows))
            .reduce(|a, b| (a.0.min(b.0), a.1.min(b.1)))
        else {
            return;
        };
        if grid == self.grid {
            return;
        }
        self.grid = grid;
        let (cols, rows) = grid;
        if let Some(master) = &self.master
            && let Err(error) = master.resize(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
        {
            log::warn!(
                "terminal {}: resize to {cols}x{rows} failed: {error}",
                self.info.session
            );
        }
        self.screen.resize(cols, rows);
        for viewer in self.viewers.values() {
            viewer.outbox.grid(cols, rows);
        }
    }
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;
    use crate::outbox::Taken;
    use portable_pty::CommandBuilder;

    fn started(script: &str, cols: u16, rows: u16) -> Arc<Session> {
        let mut command = CommandBuilder::new("sh");
        command.args(["-c", script]);
        let launch = Launch {
            command,
            title: "sh".into(),
        };
        Session::start("t".into(), "native".into(), launch, cols, rows, |_| {}).unwrap()
    }

    // The next grid a viewer is told.
    // Whether the terminal comes to be drawn at `wanted`, and never larger than the limit on the way.
    async fn drawn_at(seat: &Seat, wanted: (u16, u16)) -> bool {
        let looking = async {
            loop {
                match seat.outbox.take(65536) {
                    Taken::Grid(cols, rows) if (cols, rows) == wanted => return true,
                    Taken::Grid(cols, rows) if cols.max(rows) > MOST_CELLS => return false,
                    Taken::Nothing => seat.outbox.changed().await,
                    _ => {}
                }
            }
        };
        tokio::time::timeout(Duration::from_secs(20), looking)
            .await
            .unwrap_or(false)
    }

    // What the terminal has shown until `wanted` is in it.
    async fn shown(seat: &Seat, wanted: &str) -> bool {
        let mut all = String::new();
        let looking = async {
            while !all.contains(wanted) {
                match seat.outbox.take(65536) {
                    Taken::Bytes(bytes) => all.push_str(&String::from_utf8_lossy(&bytes)),
                    Taken::Resync => seat.resync(),
                    Taken::Nothing => seat.outbox.changed().await,
                    _ => {}
                }
            }
        };
        tokio::time::timeout(Duration::from_secs(20), looking)
            .await
            .is_ok()
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_window_said_to_be_huge_is_drawn_no_larger_than_the_contracts_limit() {
        let session = started("sleep 30", 3000, 3000);
        let seat = session.join(1, 0, 0, true, true);
        assert!(drawn_at(&seat, (MOST_CELLS, MOST_CELLS)).await);
        let typing = session.join(2, 2000, 40, true, false);
        assert!(drawn_at(&typing, (MOST_CELLS, 40)).await);
        typing.controls().resize(65535, 65535);
        assert!(drawn_at(&typing, (MOST_CELLS, MOST_CELLS)).await);
        session.end("done");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_program_that_reads_nothing_is_owed_a_bounded_amount() {
        // It asks where the cursor is two million times, says so, and has read none of the answers.
        let session = started(
            "stty raw -echo; yes \"$(printf '\\033[6n')\" | head -n 2000000 | tr -d '\\n'; echo asked; sleep 30",
            80,
            24,
        );
        let seat = session.join(1, 80, 24, true, false);
        assert!(shown(&seat, "asked").await);
        let owed = session.waiting.0.load(Ordering::Relaxed);
        assert!(owed <= INPUT_HIGH + READ_CHUNK * 4, "{owed}");
        seat.controls().input(vec![b'x'; 1000]);
        assert!(session.waiting.0.load(Ordering::Relaxed) <= owed);
        session.end("done");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn what_is_pasted_at_once_arrives_whole() {
        let session = started(
            "stty raw -echo; echo ready; head -c 3000000 | wc -c",
            80,
            24,
        );
        let seat = session.join(1, 80, 24, true, false);
        assert!(shown(&seat, "ready").await);
        seat.controls().input(vec![b'x'; 3_000_000]);
        assert!(shown(&seat, "3000000").await);
        session.end("done");
    }
}
