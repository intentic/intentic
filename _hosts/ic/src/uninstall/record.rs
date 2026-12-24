/* A RECORD OF EACH UNINSTALL THAT OUTLIVES IT (2026-12-09). On 2026-12-08 a "Remove everything" on a Windows PC
deleted ~/.intentic, and the machine agent's audit log and ic's logs with it, and afterwards nobody could tell whether a
person on the uninstaller's page, a terminal or a script had started it. So every run that is about to remove something
leaves one entry before its first step (when, ic's version, the choice, what started it, ic's own command line, the user
and the parent process) and one after its last (how each step ended), in the system's own log:

- Windows: the Application event log, source `Intentic` (event 1 started, 2 finished). It is where Windows Installer
  records every program it installs and removes, so it is where a person or an administrator looks; any signed-in user
  may write to it; and it is the system's record, which Windows rotates by its own size limit, not a file of Intentic's
  left on the PC. The source is not registered (registering takes an administrator), so Event Viewer opens the entry
  with "The description for Event ID 1 from source Intentic cannot be found" and shows the text after it.
- Linux: the system log through /dev/log (journald, or a syslog daemon), as `intentic-uninstall`.
- macOS: the unified log through `logger`, as `intentic-uninstall`.

Where the system's log does not take it (no syslog in a container or a WSL distro, say), one small file in the temp
folder instead, which no step of an uninstall deletes: /var/tmp/intentic-uninstall.log on Linux and macOS (it survives a
reboot), %TEMP%\intentic-uninstall.log on Windows. The run's last lines name where it went.

The same words that say what started the run go to every machine agent uninstall ic runs, as INTENTIC_UNINSTALL_BY,
for the agent to tell its sandboxes before it unlinks. */

use std::path::{Path, PathBuf};

use super::plan::{Choice, Planned};
use super::steps::End;

/// Set by the Windows uninstaller's hook (installer-hooks.nsh) on the ic it runs: `page` when a person answered its
/// page, `silent` (/S) or `passive` (/P) when nobody did.
pub const FROM_VAR: &str = "INTENTIC_UNINSTALL_FROM";

/// One line saying what started the uninstall and with which choice, for the machine agent (and, through WSLENV, the
/// ic inside each WSL distro, which passes it on unchanged).
pub const BY_VAR: &str = "INTENTIC_UNINSTALL_BY";

/// The system log's name for these entries: the event source on Windows, the syslog identifier elsewhere.
const SOURCE: &str = "Intentic";
const TAG: &str = "intentic-uninstall";
const FILE_NAME: &str = "intentic-uninstall.log";

/// What started this uninstall.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Origin {
    /// The Windows uninstaller's page, answered by a person.
    Page,
    /// The Windows uninstaller run without its page: `silent` (/S) or `passive` (/P).
    Unattended(&'static str),
    /// A person answered ic uninstall's question at a terminal.
    Terminal,
    /// Nothing was asked: the command line said what to do, at a terminal or not.
    Flags { command: String, terminal: bool },
    /// An outer ic uninstall (Windows, for this WSL distro), with the line it was started with.
    Nested(Option<String>),
}

impl Origin {
    /// The kind as one word, for a program reading the record.
    pub fn kind(&self) -> &'static str {
        match self {
            Origin::Page => "installer-page",
            Origin::Unattended("passive") => "installer-passive",
            Origin::Unattended(_) => "installer-silent",
            Origin::Terminal => "terminal",
            Origin::Flags { terminal: true, .. } => "terminal-flags",
            Origin::Flags {
                terminal: false, ..
            } => "script",
            Origin::Nested(_) => "nested",
        }
    }
}

/// What started the run, from what the hook said (`from`), what an outer run passed down (`inherited`), whether ic
/// asked a person anything, its own arguments and whether a terminal was there. Pure.
pub fn origin(
    from: Option<&str>,
    nested: bool,
    inherited: Option<String>,
    asked: bool,
    args: &[String],
    terminal: bool,
) -> Origin {
    if nested {
        return Origin::Nested(inherited.filter(|line| !line.trim().is_empty()));
    }
    match from.map(str::trim) {
        Some("page") => return Origin::Page,
        Some("silent") => return Origin::Unattended("silent"),
        Some("passive") => return Origin::Unattended("passive"),
        _ => {}
    }
    if asked {
        return Origin::Terminal;
    }
    Origin::Flags {
        command: std::iter::once("ic".to_string())
            .chain(args.iter().cloned())
            .collect::<Vec<_>>()
            .join(" "),
        terminal,
    }
}

/// The process that started ic, and the names of those above it as far as they are still running.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Parent {
    pub pid: u32,
    pub name: String,
    /// Its command line, where reading it is cheap (Linux, macOS).
    pub command: Option<String>,
    pub above: Vec<String>,
}

/// The choice in the words the uninstaller's page gives it.
fn choice_words(choice: Choice) -> &'static str {
    match choice {
        Choice::Everything => "Remove everything",
        Choice::KeepSandboxes => "Keep my sandboxes",
    }
}

/// The choice in ic's own words (`ic uninstall --keep-sandboxes`, the hook's `IntenticChoice`).
fn choice_id(choice: Choice) -> &'static str {
    match choice {
        Choice::Everything => "everything",
        Choice::KeepSandboxes => "keep-sandboxes",
    }
}

/// The one line that says what started the uninstall and with which choice: the record's headline and the machine
/// agent's INTENTIC_UNINSTALL_BY. The uninstaller's own words match the hook's (installer-hooks.nsh), which sets the
/// same line where it runs the agent itself. Pure.
pub fn by_line(origin: &Origin, choice: Choice, parent: Option<&Parent>) -> String {
    let words = choice_words(choice);
    let from = parent
        .map(|parent| format!(", started from {}", parent.name))
        .unwrap_or_default();
    match origin {
        Origin::Page => format!("the Intentic uninstaller's page ({words})"),
        Origin::Unattended(how) => {
            let switch = if *how == "passive" { "/P" } else { "/S" };
            format!(
                "the Intentic uninstaller, run {how} ({switch}) with no page answered ({words})"
            )
        }
        Origin::Terminal => format!("ic uninstall, answered at a terminal ({words}){from}"),
        Origin::Flags {
            command,
            terminal: true,
        } => format!("{command} at a terminal, with nothing asked ({words}){from}"),
        Origin::Flags {
            command,
            terminal: false,
        } => format!("{command} with no terminal, as a script runs it ({words}){from}"),
        Origin::Nested(Some(line)) => line.clone(),
        Origin::Nested(None) => format!("ic uninstall in Windows, for this WSL distro ({words})"),
    }
}

/// Where an entry went. Each platform's build makes only its own log's variant.
#[derive(Debug, Clone, PartialEq, Eq)]
#[allow(dead_code)]
pub enum Place {
    EventLog,
    Syslog,
    UnifiedLog,
    File(PathBuf),
}

impl Place {
    /// As the run's last lines name it, with how to read it back.
    pub fn describe(&self) -> String {
        match self {
            Place::EventLog => {
                format!("the Windows Application event log (source {SOURCE})")
            }
            Place::Syslog => format!("the system log as {TAG} (journalctl -t {TAG})"),
            Place::UnifiedLog => format!("the system log as {TAG}"),
            Place::File(path) => path.display().to_string(),
        }
    }
}

/// The sentence the run ends on. Pure.
pub fn where_sentence(places: &[Place]) -> String {
    let mut named: Vec<String> = Vec::new();
    for place in places {
        let described = place.describe();
        if !named.contains(&described) {
            named.push(described);
        }
    }
    if named.is_empty() {
        "No record of this uninstall could be kept: the system log and the temp folder both refused it.".to_string()
    } else {
        format!(
            "A record of this uninstall is in {}.",
            super::plan::and_list(&named)
        )
    }
}

/// One step as it ended.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Ended {
    id: &'static str,
    how: String,
}

/// The record of one run: what is known when it starts, and each step as it ends.
#[derive(Debug, Clone)]
pub struct Record {
    started: u64,
    version: String,
    choice: Choice,
    origin: Origin,
    /// by_line's words, said once and given to every agent uninstall.
    pub line: String,
    command: String,
    user: Option<String>,
    terminal: bool,
    parent: Option<Parent>,
    planned: Vec<&'static str>,
    steps: Vec<Ended>,
}

impl Record {
    /// A record from what is known. Pure; `here` gathers it.
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        started: u64,
        version: &str,
        choice: Choice,
        origin: Origin,
        command: String,
        user: Option<String>,
        terminal: bool,
        parent: Option<Parent>,
        planned: &[Planned],
    ) -> Record {
        let line = by_line(&origin, choice, parent.as_ref());
        Record {
            started,
            version: version.to_string(),
            choice,
            origin,
            line,
            command,
            user,
            terminal,
            parent,
            planned: planned.iter().map(|planned| planned.step.id()).collect(),
            steps: Vec::new(),
        }
    }

    /// The record of this run, on this device, now.
    pub fn here(choice: Choice, origin: Origin, terminal: bool, planned: &[Planned]) -> Record {
        Record::new(
            crate::sandbox::now_ms(),
            crate::VERSION,
            choice,
            origin,
            std::env::args_os()
                .map(|arg| arg.to_string_lossy().into_owned())
                .collect::<Vec<_>>()
                .join(" "),
            user(),
            terminal,
            parent(),
            planned,
        )
    }

    /// One step, as it ended.
    pub fn step(&mut self, id: &'static str, end: &End) {
        let how = match end {
            End::Done(None) => "done".to_string(),
            End::Done(Some(note)) => format!("done: {note}"),
            End::Skipped(why) => format!("skipped: {why}"),
            End::Left { problem, fix } => format!("left: {problem} (fix: {fix})"),
        };
        self.steps.push(Ended { id, how });
    }

    fn by(&self) -> String {
        format!("{} ({})", self.origin.kind(), self.line)
    }

    /// The entry written before the first step. Pure.
    pub fn started_text(&self) -> String {
        let mut lines = vec![
            format!("Intentic uninstall started by {}.", self.line),
            format!("when: {}", crate::util::iso_utc(self.started)),
            format!("ic: {}", self.version),
            format!("choice: {}", choice_id(self.choice)),
            format!("started by: {}", self.by()),
            format!("terminal: {}", if self.terminal { "yes" } else { "no" }),
            format!("command: {}", self.command),
        ];
        if let Some(user) = &self.user {
            lines.push(format!("user: {user}"));
        }
        if let Some(parent) = &self.parent {
            let mut said = format!("parent: {} (pid {})", parent.name, parent.pid);
            if !parent.above.is_empty() {
                said.push_str(&format!(", under {}", parent.above.join(" < ")));
            }
            lines.push(said);
            if let Some(command) = &parent.command {
                lines.push(format!("parent command: {command}"));
            }
        }
        lines.push(format!("steps: {}", self.planned.join(", ")));
        lines.join("\n")
    }

    /// The entry written after the last step, with the run's verdict. Pure.
    pub fn finished_text(&self, at: u64, verdict: &str) -> String {
        let mut lines = vec![
            format!("Intentic uninstall finished: {verdict}"),
            format!("when: {}", crate::util::iso_utc(at)),
            format!("started: {}", crate::util::iso_utc(self.started)),
            format!("ic: {}", self.version),
            format!("choice: {}", choice_id(self.choice)),
            format!("started by: {}", self.by()),
        ];
        for step in &self.steps {
            lines.push(format!("step {}: {}", step.id, step.how));
        }
        lines.join("\n")
    }

    /// The first entry, before anything is removed. Answers where it went.
    pub fn write_started(&self) -> Option<Place> {
        write(&self.started_text(), false, 1)
    }

    /// The last entry. Answers where it went.
    pub fn write_finished(&self, verdict: &str, left: usize) -> Option<Place> {
        write(
            &self.finished_text(crate::sandbox::now_ms(), verdict),
            left > 0,
            2,
        )
    }
}

/// Who ran it: the signed-in user, and under sudo whose sudo it was.
fn user() -> Option<String> {
    let var = |name: &str| std::env::var(name).ok().filter(|value| !value.is_empty());
    let user = if cfg!(windows) {
        var("USERNAME")
    } else {
        var("USER").or_else(|| var("LOGNAME"))
    }?;
    Some(match var("SUDO_USER").filter(|by| *by != user) {
        Some(by) => format!("{user} (through sudo, by {by})"),
        None => user,
    })
}

/// The entry into the system's log, else the file. `warn` marks a run that left something; `id` is the event's on
/// Windows (1 started, 2 finished).
fn write(text: &str, warn: bool, id: u32) -> Option<Place> {
    if let Some(place) = system_log(text, warn, id) {
        return Some(place);
    }
    file_places()
        .into_iter()
        .find(|path| append(path, text))
        .map(Place::File)
}

/// The files tried when the system's log refuses, in order: /var/tmp survives a reboot where /tmp often does not.
fn file_places() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if cfg!(unix) {
        dirs.push(PathBuf::from("/var/tmp"));
    }
    let temp = std::env::temp_dir();
    if !dirs.contains(&temp) {
        dirs.push(temp);
    }
    dirs.into_iter().map(|dir| dir.join(FILE_NAME)).collect()
}

/// The entry appended to `path`, a blank line after it. True when it is there. Everybody on the machine may put
/// something under this name in a shared temp folder, and this may be root: a link is not followed, a pipe is not waited
/// on, and only a plain file is written to.
fn append(path: &Path, text: &str) -> bool {
    use std::io::Write;
    let mut options = std::fs::OpenOptions::new();
    options.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let Ok(mut file) = options.open(path) else {
        return false;
    };
    file.metadata().is_ok_and(|found| found.is_file())
        && file.write_all(format!("{text}\n\n").as_bytes()).is_ok()
}

/// The entry as one line, for a log that keeps one line per message. Pure.
#[cfg_attr(windows, allow(dead_code))]
fn one_line(text: &str) -> String {
    text.lines().collect::<Vec<_>>().join(" | ")
}

/// A syslog datagram as /dev/log takes it (RFC 3164's local form): facility user, `info` or `warning`, the tag and
/// pid, the entry on one line. journald and rsyslog stamp the time themselves. Pure.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn syslog_datagram(text: &str, warn: bool, pid: u32) -> String {
    let priority = 8 + if warn { 4 } else { 6 };
    format!("<{priority}>{TAG}[{pid}]: {}", one_line(text))
}

/// The entry into the socket a syslog daemon or journald listens on. True when it took it.
#[cfg(unix)]
fn send_syslog(socket: &Path, datagram: &str) -> bool {
    use std::io::Write;
    use std::os::unix::net::{UnixDatagram, UnixStream};
    if let Ok(sender) = UnixDatagram::unbound() {
        if sender.send_to(datagram.as_bytes(), socket).is_ok() {
            return true;
        }
    }
    // syslog-ng may listen on a stream socket, where each message ends with a NUL.
    UnixStream::connect(socket)
        .and_then(|mut stream| stream.write_all(format!("{datagram}\0").as_bytes()))
        .is_ok()
}

#[cfg(target_os = "linux")]
fn system_log(text: &str, warn: bool, _id: u32) -> Option<Place> {
    send_syslog(
        Path::new("/dev/log"),
        &syslog_datagram(text, warn, std::process::id()),
    )
    .then_some(Place::Syslog)
}

#[cfg(all(unix, not(target_os = "linux")))]
fn system_log(text: &str, warn: bool, _id: u32) -> Option<Place> {
    let priority = if warn { "user.warning" } else { "user.info" };
    crate::docker::run_bounded(
        "logger",
        &["-p", priority, "-t", TAG, &one_line(text)],
        std::time::Duration::from_secs(10),
    )
    .is_ok_and(|ran| ran.code == Some(0))
    .then_some(Place::UnifiedLog)
}

/// ReportEventW with a source nobody registered: Windows files it in the Application log, which the signed-in user may
/// write without being an administrator.
#[cfg(windows)]
fn system_log(text: &str, warn: bool, id: u32) -> Option<Place> {
    use std::ffi::c_void;
    #[link(name = "advapi32")]
    extern "system" {
        fn RegisterEventSourceW(server: *const u16, source: *const u16) -> *mut c_void;
        fn ReportEventW(
            log: *mut c_void,
            kind: u16,
            category: u16,
            id: u32,
            sid: *mut c_void,
            strings: u16,
            data_size: u32,
            text: *const *const u16,
            data: *mut c_void,
        ) -> i32;
        fn DeregisterEventSource(log: *mut c_void) -> i32;
    }
    const EVENTLOG_WARNING_TYPE: u16 = 0x0002;
    const EVENTLOG_INFORMATION_TYPE: u16 = 0x0004;
    let wide = |text: &str| -> Vec<u16> { text.encode_utf16().chain(Some(0)).collect() };
    let source = wide(SOURCE);
    // One insertion string holds at most 31,839 characters; an entry is a few hundred.
    let message = wide(&text.chars().take(30_000).collect::<String>());
    // SAFETY: both strings are NUL-terminated and outlive the calls; the handle is checked and released.
    unsafe {
        let log = RegisterEventSourceW(std::ptr::null(), source.as_ptr());
        if log.is_null() {
            return None;
        }
        let strings = [message.as_ptr()];
        let kind = if warn {
            EVENTLOG_WARNING_TYPE
        } else {
            EVENTLOG_INFORMATION_TYPE
        };
        let reported = ReportEventW(
            log,
            kind,
            0,
            id,
            std::ptr::null_mut(),
            1,
            0,
            strings.as_ptr(),
            std::ptr::null_mut(),
        );
        DeregisterEventSource(log);
        (reported != 0).then_some(Place::EventLog)
    }
}

/// How many processes above ic the record names: the parent, and three more.
const ANCESTORS: usize = 4;

/// Up from `start` through `lookup` (a pid's parent pid and name), nearest first, as far as each is still there. Stops
/// past the top of the tree (pid 0, the parent of init and of Windows' System) and at a loop. Pure.
fn ancestry(start: u32, lookup: impl Fn(u32) -> Option<(u32, String)>) -> Vec<(u32, String)> {
    let mut chain: Vec<(u32, String)> = Vec::new();
    let mut pid = start;
    while chain.len() < ANCESTORS && pid > 0 && !chain.iter().any(|(seen, _)| *seen == pid) {
        let Some((above, name)) = lookup(pid) else {
            break;
        };
        chain.push((pid, name));
        pid = above;
    }
    chain
}

fn parent_from(
    chain: Vec<(u32, String)>,
    command: impl Fn(u32) -> Option<String>,
) -> Option<Parent> {
    let mut chain = chain.into_iter();
    let (pid, name) = chain.next()?;
    Some(Parent {
        pid,
        name,
        command: command(pid)
            .map(|line| line.trim().to_string())
            .filter(|line| !line.is_empty())
            .map(|line| line.chars().take(400).collect()),
        above: chain.map(|(_, name)| name).collect(),
    })
}

/// ic's parent, from /proc.
#[cfg(target_os = "linux")]
fn parent() -> Option<Parent> {
    fn lookup(pid: u32) -> Option<(u32, String)> {
        let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
        proc_stat(&stat)
    }
    let chain = ancestry(std::os::unix::process::parent_id(), lookup);
    parent_from(chain, |pid| {
        let raw = std::fs::read(format!("/proc/{pid}/cmdline")).ok()?;
        Some(
            raw.split(|byte| *byte == 0)
                .filter(|part| !part.is_empty())
                .map(|part| String::from_utf8_lossy(part).into_owned())
                .collect::<Vec<_>>()
                .join(" "),
        )
    })
}

/// A /proc/<pid>/stat line's parent pid and name: `1234 (bash) S 1200 ...`, the name in the parentheses (it may hold
/// spaces and parentheses itself, so the last `)` ends it). Pure.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn proc_stat(stat: &str) -> Option<(u32, String)> {
    let (head, rest) = stat.rsplit_once(')')?;
    let name = head.split_once('(')?.1.to_string();
    let ppid = rest.split_whitespace().nth(1)?.parse().ok()?;
    Some((ppid, name))
}

/// ic's parent, from one `ps` of every process (macOS and the other Unixes).
#[cfg(all(unix, not(target_os = "linux")))]
fn parent() -> Option<Parent> {
    let limit = std::time::Duration::from_secs(10);
    let table = crate::docker::run_bounded("ps", &["-A", "-o", "pid=,ppid=,comm="], limit)
        .ok()
        .filter(|ran| ran.code == Some(0))?
        .stdout;
    let rows: Vec<(u32, u32, String)> = table
        .lines()
        .filter_map(|line| {
            let mut fields = line.split_whitespace();
            let pid = fields.next()?.parse().ok()?;
            let ppid = fields.next()?.parse().ok()?;
            let comm = fields.collect::<Vec<_>>().join(" ");
            let name = comm.rsplit('/').next().unwrap_or(&comm).to_string();
            Some((pid, ppid, name))
        })
        .collect();
    let lookup = |pid: u32| {
        rows.iter()
            .find(|(row, _, _)| *row == pid)
            .map(|(_, ppid, name)| (*ppid, name.clone()))
    };
    let chain = ancestry(std::os::unix::process::parent_id(), lookup);
    parent_from(chain, |pid| {
        crate::docker::run_bounded("ps", &["-o", "args=", "-p", &pid.to_string()], limit)
            .ok()
            .filter(|ran| ran.code == Some(0))
            .map(|ran| ran.stdout)
    })
}

/// ic's parent, from one snapshot of the process table. Its command line is not read: that takes another process's
/// memory, and the name is what tells an Explorer from a PowerShell from the uninstaller.
#[cfg(windows)]
fn parent() -> Option<Parent> {
    use std::ffi::c_void;
    #[repr(C)]
    struct ProcessEntry {
        size: u32,
        usage: u32,
        pid: u32,
        heap: usize,
        module: u32,
        threads: u32,
        ppid: u32,
        priority: i32,
        flags: u32,
        exe: [u16; 260],
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn CreateToolhelp32Snapshot(flags: u32, pid: u32) -> *mut c_void;
        fn Process32FirstW(snapshot: *mut c_void, entry: *mut ProcessEntry) -> i32;
        fn Process32NextW(snapshot: *mut c_void, entry: *mut ProcessEntry) -> i32;
        fn CloseHandle(handle: *mut c_void) -> i32;
    }
    const TH32CS_SNAPPROCESS: u32 = 0x0000_0002;
    let mut rows: Vec<(u32, u32, String)> = Vec::new();
    // SAFETY: the entry is sized as Windows expects, the snapshot handle is checked and closed.
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot.is_null() || snapshot as isize == -1 {
            return None;
        }
        let mut entry: ProcessEntry = std::mem::zeroed();
        entry.size = std::mem::size_of::<ProcessEntry>() as u32;
        let mut more = Process32FirstW(snapshot, &mut entry) != 0;
        while more {
            let length = entry
                .exe
                .iter()
                .position(|unit| *unit == 0)
                .unwrap_or(entry.exe.len());
            rows.push((
                entry.pid,
                entry.ppid,
                String::from_utf16_lossy(&entry.exe[..length]),
            ));
            more = Process32NextW(snapshot, &mut entry) != 0;
        }
        CloseHandle(snapshot);
    }
    let lookup = |pid: u32| {
        rows.iter()
            .find(|(row, _, _)| *row == pid)
            .map(|(_, ppid, name)| (*ppid, name.clone()))
    };
    let (start, _) = lookup(std::process::id())?;
    parent_from(ancestry(start, lookup), |_| None)
}

/// WSLENV with INTENTIC_UNINSTALL_BY added, so the line reaches the ic and the agent inside a WSL distro: `/u`, from
/// Windows into Linux only. Whatever the variable already lists stays. Pure.
pub fn wslenv(existing: Option<&str>) -> String {
    let existing = existing.unwrap_or("").trim_matches(':');
    let listed = existing
        .split(':')
        .any(|entry| entry.split('/').next() == Some(BY_VAR));
    match (existing.is_empty(), listed) {
        (_, true) => existing.to_string(),
        (true, false) => format!("{BY_VAR}/u"),
        (false, false) => format!("{existing}:{BY_VAR}/u"),
    }
}

#[cfg(test)]
mod tests {
    use super::super::plan::{Planned, Step};
    use super::*;

    fn planned() -> Vec<Planned> {
        [
            Step::Stop,
            Step::Sandboxes,
            Step::Agent,
            Step::Files,
            Step::Ic,
        ]
        .into_iter()
        .map(|step| Planned {
            step,
            label: String::new(),
        })
        .collect()
    }

    fn explorer() -> Parent {
        Parent {
            pid: 4312,
            name: "powershell.exe".to_string(),
            command: None,
            above: vec![
                "WindowsTerminal.exe".to_string(),
                "explorer.exe".to_string(),
            ],
        }
    }

    // 2026-12-08T19:42:03.120Z, the moment the record would have answered.
    const STARTED: u64 = 1_796_758_923_120;

    #[test]
    fn the_hook_says_whether_a_person_answered_its_page() {
        let args = vec!["uninstall".to_string(), "--yes".to_string()];
        assert_eq!(
            origin(Some("page"), false, None, false, &args, true),
            Origin::Page
        );
        assert_eq!(
            origin(Some("silent"), false, None, false, &args, false),
            Origin::Unattended("silent")
        );
        assert_eq!(
            origin(Some("passive"), false, None, false, &args, false).kind(),
            "installer-passive"
        );
    }

    #[test]
    fn a_terminal_is_told_apart_from_a_script() {
        let args = vec!["uninstall".to_string(), "--yes".to_string()];
        assert_eq!(origin(None, false, None, true, &[], true), Origin::Terminal);
        let script = origin(None, false, None, false, &args, false);
        assert_eq!(script.kind(), "script");
        assert_eq!(
            script,
            Origin::Flags {
                command: "ic uninstall --yes".to_string(),
                terminal: false
            }
        );
        assert_eq!(
            origin(None, false, None, false, &args, true).kind(),
            "terminal-flags"
        );
        // A word the hook does not use is no claim about a page.
        assert_eq!(
            origin(Some("sometimes"), false, None, false, &args, false).kind(),
            "script"
        );
    }

    #[test]
    fn a_nested_run_keeps_the_line_it_was_started_with() {
        let outer = "the Intentic uninstaller's page (Remove everything)".to_string();
        let nested = origin(Some("page"), true, Some(outer.clone()), false, &[], false);
        assert_eq!(by_line(&nested, Choice::Everything, None), outer);
        assert_eq!(
            by_line(
                &origin(None, true, Some("  ".to_string()), false, &[], false),
                Choice::Everything,
                None
            ),
            "ic uninstall in Windows, for this WSL distro (Remove everything)"
        );
    }

    #[test]
    fn the_line_says_what_started_it_and_with_which_choice() {
        assert_eq!(
            by_line(&Origin::Page, Choice::Everything, Some(&explorer())),
            "the Intentic uninstaller's page (Remove everything)"
        );
        assert_eq!(
            by_line(&Origin::Unattended("silent"), Choice::KeepSandboxes, None),
            "the Intentic uninstaller, run silent (/S) with no page answered (Keep my sandboxes)"
        );
        assert_eq!(
            by_line(&Origin::Terminal, Choice::Everything, Some(&explorer())),
            "ic uninstall, answered at a terminal (Remove everything), started from powershell.exe"
        );
        let script = Origin::Flags {
            command: "ic uninstall --delete-data --confirm 3".to_string(),
            terminal: false,
        };
        assert_eq!(
            by_line(&script, Choice::Everything, None),
            "ic uninstall --delete-data --confirm 3 with no terminal, as a script runs it (Remove everything)"
        );
        // The line is one line: the agent forwards it as it is.
        for origin in [Origin::Page, Origin::Terminal, script] {
            assert!(!by_line(&origin, Choice::Everything, Some(&explorer())).contains('\n'));
        }
    }

    #[test]
    fn the_started_entry_holds_when_what_and_who() {
        let record = Record::new(
            STARTED,
            "1.402.0",
            Choice::Everything,
            Origin::Page,
            r"C:\Users\a\AppData\Local\Intentic\intentic-ic.exe uninstall --without-app --yes --delete-data --confirm 3".to_string(),
            Some("a".to_string()),
            false,
            Some(Parent {
                pid: 912,
                name: "Au_.exe".to_string(),
                command: None,
                above: vec![],
            }),
            &planned(),
        );
        let text = record.started_text();
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(
            lines[0],
            "Intentic uninstall started by the Intentic uninstaller's page (Remove everything)."
        );
        assert!(lines.contains(&"when: 2026-12-08T19:42:03.120Z"));
        assert!(lines.contains(&"ic: 1.402.0"));
        assert!(lines.contains(&"choice: everything"));
        assert!(lines.contains(
            &"started by: installer-page (the Intentic uninstaller's page (Remove everything))"
        ));
        assert!(lines.contains(&"terminal: no"));
        assert!(lines.contains(&"user: a"));
        assert!(lines.contains(&"parent: Au_.exe (pid 912)"));
        assert!(lines
            .iter()
            .any(|line| line.starts_with("command: ") && line.ends_with("--confirm 3")));
        assert!(lines.contains(&"steps: stop, sandboxes, agent, files, ic"));
    }

    #[test]
    fn the_finished_entry_says_how_each_step_ended() {
        let mut record = Record::new(
            STARTED,
            "1.402.0",
            Choice::Everything,
            Origin::Terminal,
            "ic uninstall".to_string(),
            None,
            true,
            Some(explorer()),
            &planned(),
        );
        assert!(record.started_text().contains(
            "parent: powershell.exe (pid 4312), under WindowsTerminal.exe < explorer.exe"
        ));
        record.step("stop", &End::Done(None));
        record.step("sandboxes", &End::Done(Some("Deleted 3.".to_string())));
        record.step(
            "agent",
            &End::Left {
                problem: "the machine agent could not remove itself.".to_string(),
                fix: "ic uninstall".to_string(),
            },
        );
        record.step("ic", &End::Skipped("Kept.".to_string()));
        let text = record.finished_text(
            STARTED + 300_000,
            "Intentic is uninstalled, except for what is listed below.",
        );
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(
            lines,
            vec![
                "Intentic uninstall finished: Intentic is uninstalled, except for what is listed below.",
                "when: 2026-12-08T19:47:03.120Z",
                "started: 2026-12-08T19:42:03.120Z",
                "ic: 1.402.0",
                "choice: everything",
                "started by: terminal (ic uninstall, answered at a terminal (Remove everything), started from powershell.exe)",
                "step stop: done",
                "step sandboxes: done: Deleted 3.",
                "step agent: left: the machine agent could not remove itself. (fix: ic uninstall)",
                "step ic: skipped: Kept.",
            ]
        );
    }

    #[test]
    fn the_file_is_one_no_step_deletes_and_entries_add_up() {
        // steps.rs `temp_logs` sweeps the temp folder's `intentic-elevated-*`; cache_paths names `intentic-docker`.
        assert!(!FILE_NAME.starts_with("intentic-elevated-"));
        assert!(!super::super::inventory::cache_paths()
            .iter()
            .any(|path| path.file_name().is_some_and(|name| name == FILE_NAME)));
        assert!(file_places()
            .iter()
            .all(|path| !path.starts_with(crate::logfile::intentic_home())));
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE_NAME);
        assert!(append(&path, "first\nline"));
        assert!(append(&path, "second"));
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            "first\nline\n\nsecond\n\n"
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_record_is_not_written_through_what_somebody_else_put_in_its_place() {
        let dir = tempfile::tempdir().unwrap();
        let kept = dir.path().join("kept");
        std::fs::write(&kept, "theirs").unwrap();
        let link = dir.path().join("link");
        std::os::unix::fs::symlink(&kept, &link).unwrap();
        let folder = dir.path().join("folder");
        std::fs::create_dir(&folder).unwrap();
        let pipe = dir.path().join("pipe");
        let name = std::ffi::CString::new(pipe.to_str().unwrap()).unwrap();
        // SAFETY: the name is NUL-terminated and outlives the call.
        assert_eq!(unsafe { libc::mkfifo(name.as_ptr(), 0o600) }, 0);
        for planted in [link, folder, pipe] {
            assert!(!append(&planted, "x"), "{}", planted.display());
        }
        assert_eq!(std::fs::read_to_string(&kept).unwrap(), "theirs");
    }

    #[test]
    fn the_run_names_where_its_record_went() {
        assert_eq!(
            where_sentence(&[Place::EventLog, Place::EventLog]),
            "A record of this uninstall is in the Windows Application event log (source Intentic)."
        );
        assert_eq!(
            where_sentence(&[Place::Syslog, Place::File(PathBuf::from("/var/tmp/intentic-uninstall.log"))]),
            "A record of this uninstall is in the system log as intentic-uninstall (journalctl -t intentic-uninstall) and /var/tmp/intentic-uninstall.log."
        );
        assert!(where_sentence(&[]).starts_with("No record"));
    }

    #[test]
    fn a_syslog_entry_is_one_line_with_its_tag() {
        assert_eq!(
            syslog_datagram("Intentic uninstall started by x.\nic: 1", false, 42),
            "<14>intentic-uninstall[42]: Intentic uninstall started by x. | ic: 1"
        );
        assert!(syslog_datagram("a", true, 1).starts_with("<12>"));
    }

    #[cfg(unix)]
    #[test]
    fn a_syslog_socket_receives_the_entry() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("log");
        let receiver = std::os::unix::net::UnixDatagram::bind(&path).unwrap();
        assert!(send_syslog(&path, "<14>intentic-uninstall[1]: hello"));
        let mut buffer = [0u8; 128];
        let read = receiver.recv(&mut buffer).unwrap();
        assert_eq!(&buffer[..read], b"<14>intentic-uninstall[1]: hello");
        assert!(!send_syslog(&dir.path().join("none"), "x"));
    }

    #[test]
    fn ancestry_walks_up_as_far_as_processes_are_still_there() {
        let table = |pid: u32| match pid {
            30 => Some((20, "bash".to_string())),
            20 => Some((10, "sshd".to_string())),
            10 => Some((7, "sshd".to_string())),
            1 => Some((0, "systemd".to_string())),
            _ => None,
        };
        let chain = ancestry(30, table);
        assert_eq!(
            chain
                .iter()
                .map(|(_, name)| name.as_str())
                .collect::<Vec<_>>(),
            vec!["bash", "sshd", "sshd"]
        );
        let parent = parent_from(chain, |_| Some("-bash ".to_string())).unwrap();
        assert_eq!(parent.pid, 30);
        assert_eq!(parent.command.as_deref(), Some("-bash"));
        assert_eq!(parent.above, vec!["sshd", "sshd"]);
        // A parent that is gone ends the walk; init is the last there is; a loop ends it too.
        assert!(ancestry(99, table).is_empty());
        assert_eq!(ancestry(1, table), vec![(1, "systemd".to_string())]);
        assert_eq!(ancestry(5, |_| Some((5, "x".to_string()))).len(), 1);
    }

    #[test]
    fn a_proc_stat_line_gives_its_parent_and_name() {
        assert_eq!(
            proc_stat("4312 (tmux: server) S 1 4312 4312 0 -1"),
            Some((1, "tmux: server".to_string()))
        );
        assert_eq!(proc_stat("garbage"), None);
    }

    #[test]
    fn wslenv_gains_the_line_and_keeps_what_it_had() {
        assert_eq!(wslenv(None), "INTENTIC_UNINSTALL_BY/u");
        assert_eq!(
            wslenv(Some("USERPROFILE/p")),
            "USERPROFILE/p:INTENTIC_UNINSTALL_BY/u"
        );
        assert_eq!(
            wslenv(Some("INTENTIC_UNINSTALL_BY/u:X")),
            "INTENTIC_UNINSTALL_BY/u:X"
        );
    }
}
