//! WHAT EACH PAGE USES, for the telemetry of Intentic OS (2026-12-28): once a minute while the browser runs, the processor
//! time and the memory of each of its pages, and of what is no page's, in a file the system reads. The system counts by
//! process, and only the engine knows which page is in which.
//!
//! The figures are the kernel's, read out here: the engine is in a container and its word is a stranger's (container.rs), so
//! it is asked for nothing but which processes a page is in, and only pages the app knows are taken from it. It costs the
//! engine that one answer. Its own task manager would keep measuring every process each second (`window/src/processes.rs`).
//!
//! Of a tab nobody looks at that uses much the person is told, here and anywhere else the engine is our own (busy.rs). That
//! is said on their screen and nowhere else, whether or not they let anything be written.
//!
//! What is written goes to whoever keeps this computer's figures: numbers, and one word of [`Kind`] each. Nothing here may
//! come to know a title or an address.

use super::super::{busy, Browser};
use super::{container, process, send};
use crate::state::write_json;
use intentic_browser_wire::{Order, Runs};
use serde::Serialize;
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::DirBuilder;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender, TryRecvError};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant, SystemTime};
use tauri::{AppHandle, Manager};

const EVERY: Duration = Duration::from_secs(60);

/// How long the engine may take to say which processes its pages are in.
const ANSWERS_WITHIN: Duration = Duration::from_secs(10);

/// The most lines there are in one file.
const MOST: usize = 200;

/// The owner's own word, and what the system came with.
const CHOICES: [&str; 2] = ["/etc/intentic/os.json", "/usr/lib/intentic-os/os.json"];

/// Where a run's figures are taken from and put.
struct Places {
    proc: PathBuf,
    choices: [PathBuf; 2],
    /// In the session's folder, where the system reads it. None where nobody does.
    file: Option<PathBuf>,
}

impl Places {
    fn here() -> Places {
        let session = std::env::var_os("XDG_RUNTIME_DIR").filter(|dir| !dir.is_empty());
        let session = session.filter(|_| container::is_wanted());
        Places {
            proc: "/proc".into(),
            choices: CHOICES.map(Into::into),
            file: session.map(|session| Path::new(&session).join("usage/tabs.json")),
        }
    }

    fn is_written(&self) -> bool {
        let said = || self.choices.each_ref().map(|file| std::fs::read(file).ok());
        self.file.is_some() && !is_off(said())
    }

    fn write(&self, figures: &Figures) {
        let Some(file) = &self.file else { return };
        let folder = file.parent().unwrap_or(file);
        let made = DirBuilder::new().recursive(true).mode(0o700).create(folder);
        match made {
            Ok(()) => drop(write_json(file, figures)),
            Err(error) => eprintln!("intentic: no folder for the browser's figures: {error}"),
        }
    }

    fn forget(&self) {
        if let Some(file) = &self.file {
            let _ = std::fs::remove_file(file);
        }
    }
}

/// Whom a round is for beside the file: whether somebody `looks` for a page that is `busy`, and is told what each used.
struct Beside<Looks, Busy> {
    looks: Looks,
    busy: Busy,
}

/// What the engine's answers come to its count by, for as long as it runs: none where nothing is counted.
#[derive(Default)]
pub struct Usage(Mutex<Option<Sender<Vec<Runs>>>>);

impl Usage {
    fn run(&self) -> MutexGuard<'_, Option<Sender<Vec<Runs>>>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn begins(&self, places: &Places) -> Receiver<Vec<Runs>> {
        // One may be there of an app that did not live to take it away.
        places.forget();
        let (say, said) = channel();
        *self.run() = Some(say);
        said
    }

    fn ends(&self, places: &Places) {
        // Held for both, or a round under way would write it once more.
        let mut run = self.run();
        if run.take().is_some() {
            places.forget();
        }
    }

    fn heard(&self, pages: Vec<Runs>) {
        if let Some(run) = &*self.run() {
            let _ = run.send(pages);
        }
    }

    /// Counts what the processes `numbers` names use, until the run ends: `every` so often it has the engine asked, which is
    /// `said` to it.
    fn count(
        &self,
        places: &Places,
        every: Duration,
        said: Receiver<Vec<Runs>>,
        ask: impl Fn(),
        numbers: impl Fn() -> Vec<u32>,
        beside: Beside<impl Fn() -> bool, impl Fn(HashMap<u32, f64>)>,
    ) {
        let mut last = Some(Round::begins());
        loop {
            match said.recv_timeout(every) {
                Err(RecvTimeoutError::Timeout) => {}
                // It came too late for the round before.
                Ok(_) => continue,
                Err(RecvTimeoutError::Disconnected) => return,
            }
            let is_written = places.is_written();
            if !is_written {
                places.forget();
                if !(beside.looks)() {
                    last = None;
                    continue;
                }
            }
            ask();
            let Ok(pages) = said.recv_timeout(ANSWERS_WITHIN) else {
                continue;
            };
            let round = Round::read(&places.proc, &numbers(), &pages, last.as_ref());
            // With none before, it is not known since when what runs used what it did.
            let figures = last.as_ref().map(|before| round.since(before));
            last = Some(round);
            if let Some(figures) = &figures {
                (beside.busy)(figures.parts(&alone(&pages)));
            }
            let _run = self.run();
            if said.try_recv() == Err(TryRecvError::Disconnected) {
                return;
            }
            if let Some(figures) = figures.filter(|_| is_written) {
                places.write(&figures);
            }
        }
    }
}

/// The engine is up: it is counted until it ends.
pub fn begins(app: &AppHandle) {
    let places = Places::here();
    let said = app.state::<Browser>().engine.usage.begins(&places);
    let app = app.clone();
    std::thread::spawn(move || {
        let ask = || send(&app, Order::Processes);
        let usage = &app.state::<Browser>().inner().engine.usage;
        let numbers = || process::numbers(&app);
        let beside = Beside {
            looks: || busy::is_any(&app),
            busy: |parts| busy::heard(&app, &parts),
        };
        usage.count(&places, EVERY, said, ask, numbers, beside);
    });
}

/// The engine ended, or is about to, and nothing is said of it any more.
pub fn ends(app: &AppHandle) {
    app.state::<Browser>().engine.usage.ends(&Places::here());
}

/// The engine's answer to a round.
pub fn heard(app: &AppHandle, mut pages: Vec<Runs>) {
    let engine = &app.state::<Browser>().inner().engine;
    let known: Vec<u32> = engine.pages().keys().copied().collect();
    pages.retain(|runs| runs.page.is_none_or(|page| known.contains(&page)));
    engine.usage.heard(pages);
}

/// Whether the owner wants nothing written, `said` being what is in [`CHOICES`]: the first that says anything of it. Pure.
fn is_off(said: [Option<Vec<u8>>; 2]) -> bool {
    let choice = said.into_iter().flatten().find_map(|said| {
        let said: Value = serde_json::from_slice(&said).ok()?;
        said["telemetry"].as_str().map(str::to_string)
    });
    choice.as_deref() == Some("off")
}

/* WHAT IS WRITTEN. */

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Page,
    Extension,
    /// A site's that runs with no page of the site's.
    Worker,
    Graphics,
    Network,
    /// The program itself, and what it draws of its own.
    Browser,
    Other,
}

/// What a page's processes used, or those of a kind that are no page's.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Line {
    /// The page's number, which it has for as long as the app runs and no other after it. An extension and a worker have
    /// the engine's for their process, and what there is one of has 0.
    tab: u32,
    kind: Kind,
    cpu_ms: u64,
    /// In bytes: what is its own, in memory or swapped out. Files and what it shares with another process are nobody's.
    memory: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
struct Figures {
    /// Milliseconds since 1970.
    at: u64,
    /// How long they are for.
    seconds: u64,
    tabs: Vec<Line>,
}

impl Figures {
    /// The part of one processor each of `pages` used.
    fn parts(&self, pages: &HashSet<u32>) -> HashMap<u32, f64> {
        let own = |line: &&Line| line.kind == Kind::Page && pages.contains(&line.tab);
        let milliseconds = self.seconds.max(1) as f64 * 1000.0;
        let lines = self.tabs.iter().filter(own);
        lines
            .map(|line| (line.tab, line.cpu_ms as f64 / milliseconds))
            .collect()
    }
}

/// The pages that share no process with another, and so have what theirs use to answer for. Pure.
fn alone(pages: &[Runs]) -> HashSet<u32> {
    let mut held: HashMap<u32, u32> = HashMap::new();
    for process in pages.iter().flat_map(|runs| &runs.processes) {
        *held.entry(*process).or_default() += 1;
    }
    let is_alone = |runs: &&Runs| runs.processes.iter().all(|process| held[process] == 1);
    let pages = pages.iter().filter(is_alone);
    pages.filter_map(|runs| runs.page).collect()
}

/* COUNTING. */

/// What a process is, as its command line has it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum What {
    /// It runs pages, or is kept for the next one: which, the engine knows by this number.
    Runs {
        number: u32,
        is_extension: bool,
    },
    Is(Kind),
    /// One the next are made from, which are called that until they are named.
    Unnamed,
}

impl What {
    /// Pure. The engine writes its own as one text, and what the system was given stands apart by zeros.
    fn of(command: &[u8]) -> What {
        let command = String::from_utf8_lossy(command);
        let mut words = command.split(['\0', ' ']);
        let value = |name: &str| words.clone().find_map(|word| word.strip_prefix(name));
        match value("--type=") {
            None => What::Is(Kind::Browser),
            Some("zygote") => What::Unnamed,
            Some("gpu-process") => What::Is(Kind::Graphics),
            Some("utility") => match value("--utility-sub-type=") {
                Some(service) if service.starts_with("network.") => What::Is(Kind::Network),
                _ => What::Is(Kind::Other),
            },
            Some("renderer") => {
                let number = value("--renderer-client-id=").and_then(|said| said.parse().ok());
                let is_extension = words.any(|word| word == "--extension-process");
                number.map_or(What::Is(Kind::Other), |number| What::Runs {
                    number,
                    is_extension,
                })
            }
            Some(_) => What::Is(Kind::Other),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Process {
    what: What,
    /// The line it is counted in.
    line: (Kind, u32),
    /// All it ever used, in milliseconds.
    cpu_ms: u64,
    memory: u64,
}

/// Everything the engine runs, at one moment.
#[derive(Debug)]
struct Round {
    at: Instant,
    /// By its number and when it began, for the system gives a number again.
    processes: HashMap<(u32, u64), Process>,
}

impl Round {
    /// Before the first: what runs from here on began with nothing.
    fn begins() -> Round {
        Round {
            at: Instant::now(),
            processes: HashMap::new(),
        }
    }

    /// Reads `numbers` in `proc`, with `pages` as the engine has them now. What a process is does not change, and is taken
    /// from the round `before`.
    fn read(proc: &Path, numbers: &[u32], pages: &[Runs], before: Option<&Round>) -> Round {
        let mut round = Round::begins();
        let owners = owners(pages);
        let per_second = per_second();
        for number in numbers {
            let at = proc.join(number.to_string());
            let read = |name: &str| std::fs::read(at.join(name)).ok();
            let used = read("stat").and_then(|stat| used(&stat));
            // One that ended meanwhile has none of them.
            let Some(((ticks, began), status)) = used.zip(read("status")) else {
                continue;
            };
            let key = (*number, began);
            let known = before.and_then(|before| before.processes.get(&key));
            let what = match known.map(|known| known.what) {
                Some(what) if what != What::Unnamed => what,
                _ => What::of(&read("cmdline").unwrap_or_default()),
            };
            let line = match what {
                What::Is(kind) => (kind, 0),
                What::Unnamed => (Kind::Other, 0),
                What::Runs {
                    number,
                    is_extension,
                } => match owners.get(&number) {
                    Some(line) => *line,
                    // One a page went on from is kept for its way back, which the engine does not say.
                    None => match known.map(|known| known.line) {
                        Some(line) if owners.values().any(|there| *there == line) => line,
                        _ if is_extension => (Kind::Extension, number),
                        _ if is_worker(&at) => (Kind::Worker, number),
                        _ => (Kind::Other, 0),
                    },
                },
            };
            let process = Process {
                what,
                line,
                cpu_ms: ticks * 1000 / per_second,
                memory: held(&status),
            };
            round.processes.insert(key, process);
        }
        round
    }

    /// What was used since `before`. What ended meanwhile is not in it: nobody has its last figures.
    fn since(&self, before: &Round) -> Figures {
        let mut sums: BTreeMap<(Kind, u32), (u64, u64)> = BTreeMap::new();
        for (key, process) in &self.processes {
            let had = before.processes.get(key).map_or(0, |had| had.cpu_ms);
            let (cpu_ms, memory) = sums.entry(process.line).or_default();
            *cpu_ms += process.cpu_ms.saturating_sub(had);
            *memory += process.memory;
        }
        let tabs = sums
            .into_iter()
            .map(|((kind, tab), (cpu_ms, memory))| Line {
                tab,
                kind,
                cpu_ms,
                memory,
            });
        let now = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH);
        let passed = self.at.duration_since(before.at);
        Figures {
            at: now.map_or(0, |now| u64::try_from(now.as_millis()).unwrap_or(0)),
            seconds: passed.as_secs_f64().round() as u64,
            tabs: heaviest(tabs.collect()),
        }
    }
}

/// The line of each process that has a page in it: the page's whose own document that is, or else of one that has something
/// of another site's there; of several the first there was. The windows' own pages are the browser's. Pure.
fn owners(pages: &[Runs]) -> HashMap<u32, (Kind, u32)> {
    let mut pages: Vec<&Runs> = pages.iter().collect();
    pages.sort_by_key(|runs| runs.page);
    let mut owners = HashMap::new();
    for is_own in [true, false] {
        for runs in &pages {
            let line = runs
                .page
                .map_or((Kind::Browser, 0), |page| (Kind::Page, page));
            for (at, process) in runs.processes.iter().enumerate() {
                if (at == 0) == is_own {
                    owners.entry(*process).or_insert(line);
                }
            }
        }
    }
    owners
}

/// The [`MOST`] of them that have the largest part of the browser's processor time and of its memory together. Pure.
fn heaviest(mut lines: Vec<Line>) -> Vec<Line> {
    let cpu: u64 = lines.iter().map(|line| line.cpu_ms).sum();
    let memory: u64 = lines.iter().map(|line| line.memory).sum();
    let part = |of: u64, all: u64| of as f64 / all.max(1) as f64;
    let weight = |line: &Line| part(line.cpu_ms, cpu) + part(line.memory, memory);
    lines.sort_by(|one, other| weight(other).total_cmp(&weight(one)));
    lines.truncate(MOST);
    lines
}

/* THE KERNEL'S OWN WORDS (proc(5)). */

/// How many of its ticks the kernel counts a second in.
fn per_second() -> u64 {
    // SAFETY: a question with a number for an argument.
    let ticks = unsafe { libc::sysconf(libc::_SC_CLK_TCK) };
    u64::try_from(ticks)
        .ok()
        .filter(|ticks| *ticks > 0)
        .unwrap_or(100)
}

/// The ticks a process used, for itself and in the kernel, and the one it began at: of its `stat`, where its name comes
/// second, in brackets, and may have any character in it. Pure.
fn used(stat: &[u8]) -> Option<(u64, u64)> {
    let stat = String::from_utf8_lossy(stat);
    let fields: Vec<&str> = stat.rsplit_once(')')?.1.split_ascii_whitespace().collect();
    let number = |at: usize| fields.get(at)?.parse::<u64>().ok();
    Some((number(11)? + number(12)?, number(19)?))
}

/// Which process began this one. Pure.
fn beginner(stat: &[u8]) -> Option<u32> {
    let stat = String::from_utf8_lossy(stat);
    let mut fields = stat.rsplit_once(')')?.1.split_ascii_whitespace();
    fields.nth(1)?.parse().ok()
}

/// Process `first`, and all that came of it.
pub fn under(first: u32) -> Vec<u32> {
    let all = std::fs::read_dir("/proc").into_iter().flatten().flatten();
    let begun: Vec<(u32, u32)> = all
        .filter_map(|entry| {
            let number = entry.file_name().to_str()?.parse().ok()?;
            Some((
                number,
                beginner(&std::fs::read(entry.path().join("stat")).ok()?)?,
            ))
        })
        .collect();
    let mut found = vec![first];
    let mut at = 0;
    while let Some(by) = found.get(at).copied() {
        found.extend(
            begun
                .iter()
                .filter(|(_, one)| *one == by)
                .map(|(one, _)| one),
        );
        at += 1;
    }
    found
}

/// The bytes that are a process's own, of its `status`: as the engine's own task manager has it. Pure.
fn held(status: &[u8]) -> u64 {
    let status = String::from_utf8_lossy(status);
    let kilobytes = |name: &str| {
        let line = status.lines().find_map(|line| line.strip_prefix(name))?;
        line.split_ascii_whitespace().next()?.parse::<u64>().ok()
    };
    let all = ["RssAnon:", "VmSwap:"].into_iter().filter_map(kilobytes);
    all.sum::<u64>() * 1024
}

/// Whether the process at `at` runs a worker that lives without a page, by the name the engine gives its thread, which the
/// kernel cuts.
fn is_worker(at: &Path) -> bool {
    let threads = std::fs::read_dir(at.join("task"))
        .into_iter()
        .flatten()
        .flatten();
    threads.into_iter().any(|thread| {
        let name = std::fs::read(thread.path().join("comm")).unwrap_or_default();
        name.starts_with(b"ServiceWorker") || name.starts_with(b"SharedWorker")
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::sync::atomic::{AtomicBool, Ordering};

    const TITLE: &str = "/usr/lib/intentic-browser --type=renderer --user-data-dir=/home/ada/profile --renderer-client-id=";

    /// A folder like `/proc`, gone with the test.
    struct Proc(PathBuf);

    impl Proc {
        fn new(name: &str) -> Proc {
            let folder = std::env::temp_dir().join(format!("usage-{name}-{}", std::process::id()));
            std::fs::create_dir_all(&folder).unwrap();
            Proc(folder)
        }

        fn runs(&self, number: u32, began: u64, command: &str, cpu_ms: u64, kilobytes: u64) {
            let at = self.0.join(number.to_string());
            std::fs::create_dir_all(at.join(format!("task/{number}"))).unwrap();
            let ticks = cpu_ms * per_second() / 1000;
            let stat = format!(
                "{number} (a page) S 1 1 1 0 -1 0 0 0 0 0 {ticks} 0 0 0 20 0 9 0 {began} 1 1"
            );
            std::fs::write(at.join("stat"), stat).unwrap();
            std::fs::write(
                at.join("status"),
                format!("Name:\ta\nRssAnon:\t{kilobytes} kB\n"),
            )
            .unwrap();
            std::fs::write(at.join("cmdline"), command).unwrap();
            self.thread(number, "intentic-browse");
        }

        fn thread(&self, number: u32, name: &str) {
            let at = self.0.join(format!("{number}/task/{number}/comm"));
            std::fs::write(at, format!("{name}\n")).unwrap();
        }
    }

    impl Drop for Proc {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn runs(page: impl Into<Option<u32>>, processes: &[u32]) -> Runs {
        Runs {
            page: page.into(),
            processes: processes.to_vec(),
        }
    }

    fn line(kind: Kind, tab: u32, cpu_ms: u64, kilobytes: u64) -> Line {
        Line {
            tab,
            kind,
            cpu_ms,
            memory: kilobytes * 1024,
        }
    }

    fn sorted(figures: Figures) -> Vec<Line> {
        let mut lines = figures.tabs;
        lines.sort_by_key(|line| (line.kind, line.tab));
        lines
    }

    #[test]
    fn each_page_has_what_its_processes_used_since_the_round_before() {
        let proc = Proc::new("rounds");
        proc.runs(
            1,
            5,
            "bwrap\0--\0/usr/lib/intentic-browser\0--wire=0",
            10,
            1,
        );
        proc.runs(2, 5, &format!("{TITLE}7 --lang=en-US"), 1000, 100);
        proc.runs(3, 5, &format!("{TITLE}8"), 500, 200);
        let numbers = [1, 2, 3, 4, 99];
        let pages = [runs(4, &[7]), runs(5, &[8])];
        let first = Round::read(&proc.0, &numbers, &pages, None);
        // The first page burns, has something of another site's in it by now, and the second is on another site.
        proc.runs(2, 5, &format!("{TITLE}7 --lang=en-US"), 31_000, 100);
        proc.runs(4, 90, &format!("{TITLE}9"), 250, 50);
        proc.runs(99, 95, &format!("{TITLE}10"), 20, 300);
        let pages = [runs(4, &[7, 9]), runs(5, &[10])];
        let second = Round::read(&proc.0, &numbers, &pages, Some(&first));
        let figures = second.since(&first);
        let of_both = [
            line(Kind::Page, 4, 30_250, 150),
            // With what it went on from, which is kept for its way back.
            line(Kind::Page, 5, 20, 500),
            line(Kind::Browser, 0, 0, 1),
        ];
        assert_eq!(sorted(figures), of_both);
        // That page closed, and the number of the first is another process's now, which used less than that had.
        proc.runs(2, 200, &format!("{TITLE}11"), 40, 10);
        let third = Round::read(&proc.0, &[2, 3], &[runs(4, &[11])], Some(&second));
        let left = [line(Kind::Page, 4, 40, 10), line(Kind::Other, 0, 0, 200)];
        assert_eq!(sorted(third.since(&second)), left);
    }

    #[test]
    fn what_is_no_pages_is_told_by_what_it_is() {
        let proc = Proc::new("kinds");
        let one = |words: &str| format!("/usr/lib/intentic-browser {words}");
        proc.runs(1, 1, "/usr/lib/intentic-browser\0--wire=0", 10, 1);
        proc.runs(2, 1, &one("--type=gpu-process --use-gl=angle"), 20, 2);
        let network = "--type=utility --utility-sub-type=network.mojom.NetworkService";
        proc.runs(3, 1, &one(network), 30, 3);
        proc.runs(
            4,
            1,
            &one("--type=utility --utility-sub-type=audio.mojom.AudioService"),
            40,
            4,
        );
        proc.runs(5, 1, &format!("{TITLE}21 --extension-process"), 50, 5);
        proc.runs(6, 1, &format!("{TITLE}22"), 60, 6);
        proc.thread(6, "ServiceWorker t");
        proc.runs(7, 1, &format!("{TITLE}23"), 70, 7);
        proc.runs(8, 1, &format!("{TITLE}24"), 80, 8);
        let round = Round::read(
            &proc.0,
            &[1, 2, 3, 4, 5, 6, 7, 8],
            &[runs(None, &[24])],
            None,
        );
        let lines = [
            line(Kind::Extension, 21, 50, 5),
            line(Kind::Worker, 22, 60, 6),
            line(Kind::Graphics, 0, 20, 2),
            line(Kind::Network, 0, 30, 3),
            // The windows' own page is of the browser's.
            line(Kind::Browser, 0, 90, 9),
            // The one kept for the next page is nobody's yet.
            line(Kind::Other, 0, 110, 11),
        ];
        assert_eq!(sorted(round.since(&Round::begins())), lines);
    }

    /// One that was read before the engine had named it is not taken for that ever after.
    #[test]
    fn a_process_is_what_it_becomes() {
        let proc = Proc::new("named");
        proc.runs(1, 1, "intentic-browser --type=zygote", 0, 1);
        let pages = [runs(4, &[7])];
        let first = Round::read(&proc.0, &[1], &pages, None);
        assert_eq!(first.processes[&(1, 1)].line, (Kind::Other, 0));
        proc.runs(1, 1, &format!("{TITLE}7"), 0, 1);
        let second = Round::read(&proc.0, &[1], &pages, Some(&first));
        assert_eq!(second.processes[&(1, 1)].line, (Kind::Page, 4));
    }

    /// Whatever a process is called: these go to whoever keeps this computer's figures.
    #[test]
    fn nothing_but_numbers_and_what_it_is_leaves_here() {
        let proc = Proc::new("private");
        let command = format!("{TITLE}7 https://bank.test/ada 'Ada - My Bank'");
        proc.runs(1, 1, &command, 600, 1024);
        proc.runs(
            2,
            1,
            &format!("{TITLE}8 --extension-process https://bank.test"),
            30,
            1,
        );
        proc.thread(1, "bank.test");
        let round = Round::read(&proc.0, &[1, 2], &[runs(4, &[7])], None);
        let figures = Figures {
            at: 1_798_000_000_000,
            seconds: 60,
            ..round.since(&Round::begins())
        };
        assert_eq!(
            serde_json::to_string(&figures).unwrap(),
            concat!(
                r#"{"at":1798000000000,"seconds":60,"tabs":["#,
                r#"{"tab":4,"kind":"page","cpuMs":600,"memory":1048576},"#,
                r#"{"tab":8,"kind":"extension","cpuMs":30,"memory":1024}]}"#
            )
        );
    }

    #[test]
    fn pages_that_share_a_process_are_one_line_of_the_first_of_them() {
        let pages = [
            runs(9, &[2, 3]),
            runs(5, &[2, 1]),
            runs(4, &[1]),
            runs(None, &[6]),
        ];
        let owners = owners(&pages);
        assert_eq!(owners[&1], (Kind::Page, 4));
        assert_eq!(
            owners[&2],
            (Kind::Page, 5),
            "its own document before a frame"
        );
        assert_eq!(owners[&3], (Kind::Page, 9));
        assert_eq!(owners[&6], (Kind::Browser, 0));
    }

    #[test]
    fn of_too_many_the_heaviest_stay_whether_busy_or_large() {
        let mut lines: Vec<Line> = (1..=300).map(|tab| line(Kind::Page, tab, 10, 10)).collect();
        lines[250].cpu_ms = 50_000;
        lines[299].memory = 1 << 33;
        let lines = heaviest(lines);
        assert_eq!(lines.len(), MOST);
        let mut first = [lines[0].tab, lines[1].tab];
        first.sort_unstable();
        assert_eq!(first, [251, 300]);
    }

    #[test]
    fn the_kernels_words_are_read_whatever_a_process_is_called() {
        let stat = b"12 (a) R 7 (b) S 1 1 1 0 -1 0 0 0 0 0 150 25 9 9 20 0 9 0 4321 1 1";
        assert_eq!(used(stat), Some((175, 4321)));
        assert_eq!(used(b"12 (a) S 1"), None);
        let status =
            b"VmRSS:\t   900 kB\nRssAnon:\t   300 kB\nRssFile:\t   600 kB\nVmSwap:\t    12 kB\n";
        assert_eq!(held(status), 312 * 1024);
        assert_eq!(held(b"Name:\tended\n"), 0);
    }

    #[test]
    fn the_owners_word_on_measuring_comes_before_the_systems() {
        let said = |text: &str| Some(text.as_bytes().to_vec());
        let (off, on) = (r#"{"telemetry":"off"}"#, r#"{"telemetry":"send"}"#);
        assert!(is_off([said(off), said(on)]) && is_off([None, said(off)]));
        assert!(is_off([said(r#"{"updates":"stage"}"#), said(off)]));
        assert!(!is_off([said(on), said(off)]) && !is_off([None, None]));
        assert!(!is_off([said("not json"), None]));
    }

    #[test]
    fn a_file_is_there_while_the_engine_runs_and_the_owner_lets_it() {
        let proc = Proc::new("file");
        proc.runs(1, 1, &format!("{TITLE}7"), 600, 1024);
        let places = Places {
            proc: proc.0.clone(),
            choices: ["owner.json", "system.json"].map(|name| proc.0.join(name)),
            file: Some(proc.0.join("run/usage/tabs.json")),
        };
        let file = proc.0.join("run/usage/tabs.json");
        let usage = Usage::default();
        let said = usage.begins(&places);
        let until = |is: &dyn Fn() -> bool| {
            let begun = Instant::now();
            while !is() {
                assert!(
                    begun.elapsed() < Duration::from_secs(20),
                    "it did not come to that"
                );
                std::thread::sleep(Duration::from_millis(2));
            }
        };
        std::thread::scope(|scope| {
            let (usage, places, file) = (&usage, &places, &file);
            let ask = || usage.heard(vec![runs(4, &[7])]);
            let every = Duration::from_millis(5);
            let looked: &AtomicBool = Box::leak(Box::default());
            let (tell, told) = channel();
            let beside = Beside {
                looks: move || looked.load(Ordering::Relaxed),
                busy: move |parts| drop(tell.send(parts)),
            };
            scope.spawn(move || usage.count(places, every, said, ask, || vec![1], beside));
            until(&|| file.exists());
            let read = std::fs::read(file).unwrap();
            let read: Value = serde_json::from_slice(&read).unwrap();
            assert_eq!(
                (&read["tabs"][0]["tab"], &read["tabs"][0]["kind"]),
                (&4.into(), &"page".into())
            );
            let folder = std::fs::metadata(file.parent().unwrap()).unwrap();
            assert_eq!(folder.permissions().mode() & 0o777, 0o700);
            std::fs::write(&places.choices[0], r#"{"telemetry":"off"}"#).unwrap();
            until(&|| !file.exists());
            // Whoever looks for a busy page is told all the same, and nothing is written of it.
            while told.try_recv().is_ok() {}
            looked.store(true, Ordering::Relaxed);
            let parts: HashMap<u32, f64> = told.recv().unwrap();
            assert_eq!(parts.keys().collect::<Vec<_>>(), [&4]);
            assert!(!file.exists());
            std::fs::remove_file(&places.choices[0]).unwrap();
            until(&|| file.exists());
            usage.ends(places);
            assert!(!file.exists());
        });
        // The count has ended too, and wrote nothing on its way out.
        assert!(!file.exists());
    }

    #[test]
    fn a_page_answers_only_for_what_it_shares_with_no_other() {
        let pages = [
            runs(4, &[1, 2]),
            runs(5, &[2]),
            runs(6, &[3]),
            runs(None, &[7]),
        ];
        assert_eq!(alone(&pages), HashSet::from([6]));
        let figures = Figures {
            at: 0,
            seconds: 60,
            tabs: vec![
                line(Kind::Page, 4, 60_000, 1),
                line(Kind::Page, 6, 30_000, 1),
            ],
        };
        assert_eq!(figures.parts(&alone(&pages)), HashMap::from([(6, 0.5)]));
    }

    #[test]
    fn what_came_of_a_process_is_found() {
        let mut child = std::process::Command::new("sleep")
            .arg("20")
            .spawn()
            .unwrap();
        let found = under(std::process::id());
        let _ = child.kill();
        let _ = child.wait();
        assert!(found.contains(&child.id()) && found[0] == std::process::id());
        assert!(!under(child.id()).contains(&std::process::id()));
    }

    /// This process against what it knows of itself.
    #[test]
    fn a_real_process_is_read_as_the_kernel_has_it() {
        let own = std::process::id();
        let before = Round::read(Path::new("/proc"), &[own], &[], None);
        let kept = vec![1u8; 64 << 20];
        while Round::read(Path::new("/proc"), &[own], &[], None)
            .since(&before)
            .tabs[0]
            .cpu_ms
            < 50
        {
            std::hint::black_box(&kept);
        }
        let after = Round::read(Path::new("/proc"), &[own], &[], Some(&before)).since(&before);
        assert_eq!((after.tabs.len(), after.tabs[0].kind), (1, Kind::Browser));
        assert!(after.tabs[0].memory >= 64 << 20, "{after:?}");
    }
}
