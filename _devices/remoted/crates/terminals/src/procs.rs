//! The processes a terminal started, as the kernel tells them (Linux, from `/proc`): what runs in front of the shell, what
//! a force quit ends, and what a closed terminal ends. A terminal's shell is a session leader (portable-pty's child calls
//! `setsid` before it runs the shell), so its session id is its pid, and every process it started that did not leave with
//! a `setsid` of its own carries that id: background jobs, a dev server whose launcher exited, turbo's workers. The kernel
//! hangs up only the foreground group when the shell goes, so those would outlive the terminal without this.
//!
//! On Windows closing the pseudo-console ends its console's processes, and what runs in front is read from what the shell
//! started (consoles.rs), its number standing for the group's. macOS is not a platform remoted ships for: nothing is read
//! and nothing is signalled there.

use std::time::Duration;

use portable_pty::MasterPty;

/// Whether this platform reads what runs in front of a terminal's shell (and so says it, and force quits it).
pub const FOREGROUND: bool = cfg!(any(target_os = "linux", windows));

/// How long a closed terminal's processes have between SIGTERM and SIGKILL.
pub const TERM_PATIENCE: Duration = Duration::from_secs(3);

// How long after its first SIGKILL a session is still looked at for what was started in between.
#[cfg(target_os = "linux")]
const KILL_PATIENCE: Duration = Duration::from_secs(1);

// How often a closing session is looked at for what is left of it.
#[cfg(target_os = "linux")]
const LOOK_EVERY: Duration = Duration::from_millis(100);

/// The terminal's foreground process group when it is not the shell's own: something runs in front. None at the prompt,
/// where the group cannot be read, and on a platform that reads none.
#[cfg(not(windows))]
fn foreground_group(master: &(dyn MasterPty + Send), shell: Option<u32>) -> Option<i32> {
    #[cfg(target_os = "linux")]
    {
        let shell = i32::try_from(shell?).ok()?;
        master
            .process_group_leader()
            .filter(|group| *group > 1 && *group != shell)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (master, shell);
        None
    }
}

/// What runs in front of the terminal's shell, and what it is called.
pub fn in_front(master: &(dyn MasterPty + Send), shell: Option<u32>) -> Option<(i32, String)> {
    #[cfg(windows)]
    {
        let _ = master;
        let (front, name) = crate::consoles::front(shell?)?;
        Some((i32::try_from(front).ok()?, name))
    }
    #[cfg(not(windows))]
    {
        let group = foreground_group(master, shell)?;
        Some((group, group_name(group).unwrap_or_default()))
    }
}

/// Whether the shell runs something now, asked of the system rather than of what a viewer was last told: a terminal
/// nobody watches is looked at by nobody.
pub fn busy(shell: u32) -> bool {
    #[cfg(target_os = "linux")]
    {
        said(&format!("/proc/{shell}/stat")).is_some_and(|stat| something_in_front(&stat))
    }
    #[cfg(windows)]
    {
        crate::consoles::front(shell).is_some()
    }
    #[cfg(not(any(target_os = "linux", windows)))]
    {
        let _ = shell;
        false
    }
}

// What the kernel says in a file of /proc. A name in it is cut at 15 bytes, in the middle of a character too, and may be
// no UTF-8 to begin with.
#[cfg(target_os = "linux")]
fn said(path: &str) -> Option<String> {
    let bytes = std::fs::read(path).ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

// A shell's own line in /proc: its terminal belongs to a group other than its own (tpgid beside pgrp).
#[cfg(target_os = "linux")]
fn something_in_front(stat: &str) -> bool {
    let Some((_, after)) = stat.rsplit_once(')') else {
        return false;
    };
    let mut fields = after.split_ascii_whitespace().skip(2);
    let own = fields.next().and_then(|own| own.parse::<i32>().ok());
    let front = fields.nth(2).and_then(|front| front.parse::<i32>().ok());
    front.is_some_and(|front| front > 1) && front != own
}

/// What a foreground group is called: its leader's name, or a member's once the leader has gone (the first of a
/// pipeline that finished before the rest).
#[cfg(not(windows))]
fn group_name(group: i32) -> Option<String> {
    #[cfg(target_os = "linux")]
    {
        match said(&format!("/proc/{group}/comm")) {
            Some(comm) => Some(comm.trim_end_matches('\n').to_owned()),
            None => table()
                .into_iter()
                .find(|process| process.pgrp == group && process.alive())
                .map(|process| process.comm),
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = group;
        None
    }
}

/// Force quit: SIGKILL to the foreground `group` and to every process of the shell's session that descends from one of
/// its members (a worker that made a group of its own), the shell never. Read before anything is signalled, since a
/// killed parent's children are handed to init and descend from it no longer. Blocking (it reads `/proc`); how many
/// processes it found to end.
pub fn force_quit(shell: u32, group: i32) -> usize {
    #[cfg(target_os = "linux")]
    {
        let Ok(shell) = i32::try_from(shell) else {
            return 0;
        };
        if group <= 1 || group == shell {
            return 0;
        }
        let targets: Vec<i32> = force_quit_targets(&table(), shell, group)
            .into_iter()
            .filter(|pid| *pid != shell)
            .collect();
        // The group at once, so nothing it forks in between is missed; then what left it.
        signal(-group, libc::SIGKILL);
        for pid in &targets {
            signal(*pid, libc::SIGKILL);
        }
        targets.len()
    }
    #[cfg(windows)]
    {
        match u32::try_from(group) {
            Ok(front) if front != shell => crate::consoles::end(front),
            _ => 0,
        }
    }
    #[cfg(not(any(target_os = "linux", windows)))]
    {
        let _ = (shell, group);
        0
    }
}

/// Ends everything a closed terminal's shell started, the shell included: SIGTERM to every process of its session (a
/// stopped one continued, so it hears it), and SIGKILL to what is left after [`TERM_PATIENCE`]. On a thread of its own,
/// so the hub is not held; [`ending`] counts the sessions still being ended and [`end_now`] cuts them short.
pub fn end_session(shell: Option<u32>) {
    #[cfg(target_os = "linux")]
    {
        let Some(sid) = shell.and_then(|pid| i32::try_from(pid).ok()) else {
            return;
        };
        if sid <= 1 {
            return;
        }
        {
            let mut ending = ENDING.lock().expect("ending poisoned");
            if ending.contains(&sid) {
                return;
            }
            ending.push(sid);
        }
        let started = std::thread::Builder::new()
            .name(format!("term-end-{sid}"))
            .spawn(move || {
                let killed = ladder(sid, TERM_PATIENCE);
                if killed > 0 {
                    log::info!(
                        "session {sid}: {killed} process(es) still running {TERM_PATIENCE:?} after SIGTERM were killed"
                    );
                }
                ENDING
                    .lock()
                    .expect("ending poisoned")
                    .retain(|held| *held != sid);
            ENDED.notify_waiters();
            });
        if started.is_err() {
            // No thread to wait in: what the terminal started is told to go, and killed at once.
            let members = session_members(&table(), sid);
            for pid in &members {
                signal(*pid, libc::SIGKILL);
            }
            ENDING
                .lock()
                .expect("ending poisoned")
                .retain(|held| *held != sid);
            ENDED.notify_waiters();
        }
    }
    #[cfg(not(target_os = "linux"))]
    let _ = shell;
}

// Rung each time a session leaves ENDING, so remoted's exit waits on it rather than looking again.
static ENDED: std::sync::LazyLock<tokio::sync::Notify> =
    std::sync::LazyLock::new(tokio::sync::Notify::new);

/// Resolves the next time a session stops being ended. Take it BEFORE reading [`ending`]: a session that ends between the
/// read and the wait still wakes it.
pub fn session_ended() -> tokio::sync::futures::Notified<'static> {
    ENDED.notified()
}

/// Sessions still being ended.
#[cfg(target_os = "linux")]
pub fn ending() -> usize {
    ENDING.lock().expect("ending poisoned").len()
}

/// Sessions still being ended: none where none is.
#[cfg(not(target_os = "linux"))]
pub fn ending() -> usize {
    0
}

/// remoted is about to exit: whatever is left of every session still being ended is killed now rather than after its
/// patience, which the exit would cut short anyway.
pub fn end_now() {
    #[cfg(target_os = "linux")]
    {
        let sessions = ENDING.lock().expect("ending poisoned").clone();
        if sessions.is_empty() {
            return;
        }
        let table = table();
        for sid in sessions {
            for pid in session_members(&table, sid) {
                signal(pid, libc::SIGKILL);
            }
        }
    }
}

#[cfg(target_os = "linux")]
static ENDING: std::sync::Mutex<Vec<i32>> = std::sync::Mutex::new(Vec::new());

// SIGTERM, then SIGKILL to what is left once `patience` has passed; how many were killed.
#[cfg(target_os = "linux")]
fn ladder(sid: i32, patience: Duration) -> usize {
    let started = std::time::Instant::now();
    let first = table();
    let members: Vec<&Proc> = first
        .iter()
        .filter(|process| process.session == sid && process.alive())
        .collect();
    if members.is_empty() {
        return 0;
    }
    for process in &members {
        signal(process.pid, libc::SIGTERM);
        if process.state == 'T' {
            signal(process.pid, libc::SIGCONT);
        }
    }
    let mut killed = 0;
    // allow(product-polling): a session's processes are not remoted's children, so their exit is no event here, and they
    // may fork while ending (a pidfd per pid would miss those); looked at only while this session is being ended, up to
    // the patience.
    loop {
        std::thread::sleep(LOOK_EVERY);
        let left = session_members(&table(), sid);
        if left.is_empty() {
            return killed;
        }
        if started.elapsed() >= patience {
            for pid in &left {
                signal(*pid, libc::SIGKILL);
            }
            killed = killed.max(left.len());
            // One that even this does not end waits for a device, and nothing here can help it.
            if started.elapsed() >= patience + KILL_PATIENCE {
                return killed;
            }
        }
    }
}

// A signal to `pid` (a group when negative), never to everyone (-1), our own group (0) or init.
#[cfg(target_os = "linux")]
fn signal(pid: i32, signal: libc::c_int) {
    if pid == 0 || pid.abs() <= 1 {
        return;
    }
    // SAFETY: kill(2) with a checked pid; a process already gone is ESRCH, which is what was wanted.
    unsafe {
        libc::kill(pid, signal);
    }
}

/// One process, as `/proc/<pid>/stat` says it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Proc {
    pub pid: i32,
    pub comm: String,
    pub state: char,
    pub ppid: i32,
    pub pgrp: i32,
    pub session: i32,
}

impl Proc {
    // A zombie is dead already, waiting for its parent to read its status: nothing to signal, nothing to wait for.
    fn alive(&self) -> bool {
        !matches!(self.state, 'Z' | 'X' | 'x')
    }
}

/// `/proc/<pid>/stat`: `pid (comm) state ppid pgrp session …`. The name may hold spaces and parentheses of its own, so
/// it runs to the last `)`.
pub fn parse_stat(text: &str) -> Option<Proc> {
    let open = text.find('(')?;
    let close = text.rfind(')')?;
    if close < open {
        return None;
    }
    let pid = text[..open].trim().parse().ok()?;
    let comm = text[open + 1..close].to_owned();
    let mut fields = text[close + 1..].split_whitespace();
    let state = fields.next()?.chars().next()?;
    let ppid = fields.next()?.parse().ok()?;
    let pgrp = fields.next()?.parse().ok()?;
    let session = fields.next()?.parse().ok()?;
    Some(Proc {
        pid,
        comm,
        state,
        ppid,
        pgrp,
        session,
    })
}

/// Every process this one can see, from `/proc`; a process gone between the listing and its read is left out.
#[cfg(target_os = "linux")]
pub fn table() -> Vec<Proc> {
    let Ok(listing) = std::fs::read_dir("/proc") else {
        return Vec::new();
    };
    listing
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let name = entry.file_name();
            let name = name.to_str()?;
            if name.is_empty() || !name.bytes().all(|byte| byte.is_ascii_digit()) {
                return None;
            }
            parse_stat(&said(&format!("/proc/{name}/stat"))?)
        })
        .collect()
}

/// The live processes of session `sid`.
pub fn session_members(table: &[Proc], sid: i32) -> Vec<i32> {
    table
        .iter()
        .filter(|process| process.session == sid && process.alive())
        .map(|process| process.pid)
        .collect()
}

/// What a force quit of `group` in session `sid` ends: the group's live members, and every live process of the session
/// that descends from one of them. A process that left the session with a `setsid` of its own (a daemon) is spared, and
/// so are its children, which are in its session.
pub fn force_quit_targets(table: &[Proc], sid: i32, group: i32) -> Vec<i32> {
    let mut chosen: Vec<i32> = table
        .iter()
        .filter(|process| process.pgrp == group && process.session == sid)
        .map(|process| process.pid)
        .collect();
    let mut at = 0;
    while at < chosen.len() {
        let parent = chosen[at];
        for child in table {
            if child.ppid == parent && child.session == sid && !chosen.contains(&child.pid) {
                chosen.push(child.pid);
            }
        }
        at += 1;
    }
    chosen.retain(|pid| {
        table
            .iter()
            .any(|process| process.pid == *pid && process.alive())
    });
    chosen
}

#[cfg(test)]
mod tests {
    use super::*;

    fn proc(pid: i32, comm: &str, ppid: i32, pgrp: i32, session: i32) -> Proc {
        Proc {
            pid,
            comm: comm.to_owned(),
            state: 'S',
            ppid,
            pgrp,
            session,
        }
    }

    #[test]
    fn a_stat_line_reads_with_spaces_and_parentheses_in_the_name() {
        let line = "4242 (tmux: server (1)) S 1 4242 4242 0 -1 4194560 1006 0 0 0 3 1 0 0 20 0 1 0 1234 \
                    8000000 900 18446744073709551615 1 1 0 0 0 0 0 0 0 0 0 0 17 3 0 0 0 0 0\n";
        assert_eq!(
            parse_stat(line),
            Some(Proc {
                pid: 4242,
                comm: "tmux: server (1)".into(),
                state: 'S',
                ppid: 1,
                pgrp: 4242,
                session: 4242,
            })
        );
        let zombie = parse_stat("77 (sleep) Z 70 77 70 34817 77 4228108 0 0").unwrap();
        assert_eq!((zombie.state, zombie.ppid, zombie.session), ('Z', 70, 70));
        assert!(!zombie.alive());
        assert_eq!(parse_stat(""), None);
        assert_eq!(parse_stat("12 (cut"), None);
        assert_eq!(parse_stat("12 (x) S 1 2"), None);
        assert_eq!(parse_stat("x (y) S 1 2 3"), None);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_shell_runs_something_while_its_terminal_belongs_to_another_group() {
        assert!(something_in_front(
            "70 (ba) sh) S 1 70 70 34817 77 4228108 0"
        ));
        assert!(!something_in_front(
            "70 (bash) S 1 70 70 34817 70 4228108 0"
        ));
        // No terminal at all, and a line cut short.
        assert!(!something_in_front("70 (bash) S 1 70 70 0 -1 4228108 0"));
        assert!(!something_in_front("70 (bash) S 1 70"));
    }

    // A terminal's session 100: the shell (100), `make` in front (200) running a compiler (201) and a worker that made a
    // group of its own (210) with a child (211), a daemon `make` started that left with a setsid (220, and its child 221),
    // a background job (300), a dev server whose launcher exited (310, now init's), and a zombie of the group (202).
    // 400 is another terminal's.
    fn terminal() -> Vec<Proc> {
        let mut zombie = proc(202, "cc", 200, 200, 100);
        zombie.state = 'Z';
        vec![
            proc(1, "init", 0, 1, 1),
            proc(100, "bash", 50, 100, 100),
            proc(200, "make", 100, 200, 100),
            proc(201, "cc", 200, 200, 100),
            zombie,
            proc(210, "worker", 200, 210, 100),
            proc(211, "worker-child", 210, 210, 100),
            proc(220, "daemon", 200, 220, 220),
            proc(221, "daemon-child", 220, 220, 220),
            proc(300, "sleep", 100, 300, 100),
            proc(310, "node", 1, 309, 100),
            proc(400, "bash", 50, 400, 400),
        ]
    }

    #[test]
    fn a_force_quit_takes_the_group_and_what_it_started_in_the_session_and_spares_the_shell() {
        let mut targets = force_quit_targets(&terminal(), 100, 200);
        targets.sort_unstable();
        assert_eq!(targets, [200, 201, 210, 211]);
        // A background job is its own group, and started nothing.
        assert_eq!(force_quit_targets(&terminal(), 100, 300), [300]);
        assert!(force_quit_targets(&terminal(), 100, 999).is_empty());
    }

    #[test]
    fn a_closed_terminal_ends_its_whole_session_and_nothing_outside_it() {
        let mut members = session_members(&terminal(), 100);
        members.sort_unstable();
        assert_eq!(members, [100, 200, 201, 210, 211, 300, 310]);
        assert_eq!(session_members(&terminal(), 400), [400]);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn this_process_reads_from_proc_as_it_is() {
        let me = std::process::id() as i32;
        let found = table()
            .into_iter()
            .find(|process| process.pid == me)
            .expect("this process is in /proc");
        // SAFETY: getsid(0) and getpgrp() read this process's own ids.
        let (sid, pgrp) = unsafe { (libc::getsid(0), libc::getpgrp()) };
        assert_eq!((found.session, found.pgrp), (sid, pgrp));
        assert!(found.alive());
    }

    // The kernel cuts a name at 15 bytes: here in the middle of its last letter.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_process_whose_name_is_no_text_is_listed_and_named_all_the_same() {
        let folder = std::env::temp_dir().join(format!("terminals-name-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let program = folder.join("łóżłóżłóż");
        std::fs::copy("/bin/sleep", &program).unwrap();
        let mut child = std::process::Command::new(&program)
            .arg("30")
            .spawn()
            .unwrap();
        let pid = child.id() as i32;
        let named = |name: Option<String>| name.is_some_and(|name| name.starts_with("łóżłóżł"));
        let started = std::time::Instant::now();
        while !named(group_name(pid)) && started.elapsed() < Duration::from_secs(10) {
            std::thread::sleep(Duration::from_millis(20));
        }
        let (name, listed) = (group_name(pid), table());
        let _ = child.kill();
        let _ = child.wait();
        let _ = std::fs::remove_dir_all(&folder);
        assert!(named(name.clone()), "{name:?}");
        let found = listed.into_iter().find(|process| process.pid == pid);
        assert!(named(found.map(|process| process.comm)));
    }
}
