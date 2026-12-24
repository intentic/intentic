//! What a Windows terminal's shell runs, read from the processes it started: ConPTY has no foreground group to ask for.
//! A shell waits for the console program it starts, so the newest one it has is what is in front. A program with a window
//! of its own (Notepad, an editor) was let go of the moment it started and outlives the terminal, so it is none.

/// One process, as Windows lists it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Listed {
    pub pid: u32,
    pub parent: u32,
    /// Its program's file, `node.exe`.
    pub name: String,
}

/// What draws a console or carries a distro's, beside whatever runs in it.
const HOSTS: [&str; 5] = [
    "conhost.exe",
    "OpenConsole.exe",
    "wslhost.exe",
    "wslrelay.exe",
    "wsl.exe",
];

/// What `shell` started that is not a console's own machinery, newest last. `since` says when a process started, none for
/// one that is gone; Windows gives a dead parent's number away, so a child older than its parent is somebody else's.
pub fn started_by(
    table: &[Listed],
    shell: u32,
    since: impl Fn(u32) -> Option<u64>,
) -> Vec<&Listed> {
    let Some(own) = since(shell) else {
        return Vec::new();
    };
    let mut found: Vec<(u64, &Listed)> = table
        .iter()
        .filter(|process| process.parent == shell && process.pid != shell)
        .filter(|process| {
            !HOSTS
                .iter()
                .any(|host| process.name.eq_ignore_ascii_case(host))
        })
        .filter_map(|process| Some((since(process.pid)?, process)))
        .filter(|(at, _)| *at >= own)
        .collect();
    found.sort_by_key(|(at, _)| *at);
    found.into_iter().map(|(_, process)| process).collect()
}

/// Whether a program's file says it opens windows rather than running in a console; its first few hundred bytes are enough.
/// One that cannot be told is taken for a console's.
pub fn windowed(file: &[u8]) -> bool {
    const GUI: u16 = 2;
    let at = |from: usize, count: usize| file.get(from..from + count);
    let header = at(0x3c, 4)
        .and_then(|bytes| bytes.try_into().ok())
        .map(u32::from_le_bytes)
        .and_then(|header| usize::try_from(header).ok());
    let Some(header) = header.filter(|header| at(*header, 4) == Some(b"PE\0\0")) else {
        return false;
    };
    // Past the signature and the file header, the subsystem stands at the same place in a 32- and a 64-bit program.
    at(header + 4 + 20 + 68, 2) == Some(&GUI.to_le_bytes())
}

/// A program's file as a person names it: `node` for `node.exe`.
pub fn shown(file: &str) -> String {
    let cut = file.len().saturating_sub(4);
    match file.get(cut..) {
        Some(end) if end.eq_ignore_ascii_case(".exe") => file[..cut].to_owned(),
        _ => file.to_owned(),
    }
}

/// `pid` and every process under it.
pub fn tree(table: &[Listed], pid: u32, since: impl Fn(u32) -> Option<u64> + Copy) -> Vec<u32> {
    let mut chosen = vec![pid];
    let mut at = 0;
    while at < chosen.len() {
        for child in started_by(table, chosen[at], since) {
            if !chosen.contains(&child.pid) {
                chosen.push(child.pid);
            }
        }
        at += 1;
    }
    chosen
}

#[cfg(windows)]
mod system {
    use super::{Listed, shown, started_by, tree, windowed};
    use std::io::Read;
    use std::mem::size_of;
    use windows_sys::Win32::Foundation::{CloseHandle, FILETIME, HANDLE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
        TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::Threading::{
        GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE,
        QueryFullProcessImageNameW, TerminateProcess,
    };

    struct Held(HANDLE);

    impl Drop for Held {
        fn drop(&mut self) {
            // SAFETY: a handle this type was made with, closed once.
            unsafe {
                CloseHandle(self.0);
            }
        }
    }

    fn table() -> Vec<Listed> {
        let mut found = Vec::new();
        // SAFETY: the snapshot is closed as `held` goes, and the entry is told its own size before it is written to.
        unsafe {
            let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snapshot == INVALID_HANDLE_VALUE {
                return found;
            }
            let held = Held(snapshot);
            let mut entry: PROCESSENTRY32W = std::mem::zeroed();
            entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;
            let mut more = Process32FirstW(held.0, &mut entry);
            while more != 0 {
                let end = entry
                    .szExeFile
                    .iter()
                    .position(|unit| *unit == 0)
                    .unwrap_or(entry.szExeFile.len());
                found.push(Listed {
                    pid: entry.th32ProcessID,
                    parent: entry.th32ParentProcessID,
                    name: String::from_utf16_lossy(&entry.szExeFile[..end]),
                });
                more = Process32NextW(held.0, &mut entry);
            }
        }
        found
    }

    fn open(pid: u32, access: u32) -> Option<Held> {
        // SAFETY: a plain open; what it answers is null or a handle this process owns.
        let handle = unsafe { OpenProcess(access, 0, pid) };
        (!handle.is_null()).then_some(Held(handle))
    }

    pub(super) fn since(pid: u32) -> Option<u64> {
        since_of(&open(pid, PROCESS_QUERY_LIMITED_INFORMATION)?)
    }

    fn since_of(process: &Held) -> Option<u64> {
        let none = FILETIME {
            dwLowDateTime: 0,
            dwHighDateTime: 0,
        };
        let (mut made, mut ended, mut kernel, mut user) = (none, none, none, none);
        // SAFETY: four times of this frame's own to write to.
        let told =
            unsafe { GetProcessTimes(process.0, &mut made, &mut ended, &mut kernel, &mut user) };
        (told != 0).then(|| u64::from(made.dwHighDateTime) << 32 | u64::from(made.dwLowDateTime))
    }

    fn opens_windows(pid: u32) -> bool {
        let Some(process) = open(pid, PROCESS_QUERY_LIMITED_INFORMATION) else {
            return false;
        };
        let mut path = [0u16; 1024];
        let mut length = path.len() as u32;
        // SAFETY: a buffer of this frame's own, its length said.
        let told =
            unsafe { QueryFullProcessImageNameW(process.0, 0, path.as_mut_ptr(), &mut length) };
        if told == 0 {
            return false;
        }
        let path = String::from_utf16_lossy(&path[..length as usize]);
        let mut head = Vec::new();
        std::fs::File::open(path)
            .and_then(|file| file.take(4096).read_to_end(&mut head))
            .is_ok_and(|_| windowed(&head))
    }

    /// What runs in front of `shell`, and what its program is called.
    pub fn front(shell: u32) -> Option<(u32, String)> {
        let table = table();
        started_by(&table, shell, since)
            .into_iter()
            .rev()
            .find(|process| !opens_windows(process.pid))
            .map(|process| (process.pid, shown(&process.name)))
    }

    /// Ends `front` and everything under it; how many there were.
    pub fn end(front: u32) -> usize {
        // When each started, before the first one goes: a number that is free is soon another process's.
        let all: Vec<(u32, Option<u64>)> = tree(&table(), front, since)
            .into_iter()
            .map(|pid| (pid, since(pid)))
            .collect();
        for (pid, started) in &all {
            if let Some(started) = started {
                terminate(*pid, *started);
            }
        }
        all.len()
    }

    // Ends the process of this number that started then, and none that has the number since.
    pub(super) fn terminate(pid: u32, started: u64) {
        let access = PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION;
        if let Some(process) = open(pid, access)
            && since_of(&process) == Some(started)
        {
            // SAFETY: a process opened for this, by the handle just made.
            unsafe {
                TerminateProcess(process.0, 1);
            }
        }
    }
}

#[cfg(windows)]
pub use system::{end, front};

/* A DISTRO'S SHELL is a Linux process no list of Windows' has, so its distro is asked, by the name each of our shells was
 * started with (shell.rs `NAMED`). Asked as the app is about to quit and never on a clock: it starts a program there. */

/// Prints the name of each of our terminals that has something in front of its shell: a session whose terminal belongs to
/// a group other than its leader's.
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
const BUSY_THERE: &str = r#"for at in $(grep -lz "^INTENTIC_TERMINAL=" /proc/[0-9]*/environ 2>/dev/null); do
  dir=${at%/environ}
  read -r stat 2>/dev/null < "$dir/stat" || continue
  set -- ${stat##*) }
  [ "${6:-0}" -gt 0 ] && [ "$6" != "$4" ] || continue
  tr '\0' '\n' < "$at" 2>/dev/null | sed -n 's/^INTENTIC_TERMINAL=//p'
done | sort -u"#;

/// The names of the terminals in `distro` whose shells run something now; none where the distro does not answer in time,
/// which says nothing of what runs there.
#[cfg(windows)]
pub fn busy_in(distro: &str, patience: std::time::Duration) -> Option<Vec<String>> {
    use std::os::windows::process::CommandExt;
    // CREATE_NO_WINDOW: this process may have no console, and wsl.exe would get one on the person's screen.
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let started = std::process::Command::new("wsl.exe")
        .args(["-d", distro, "--exec", "sh", "-c", BUSY_THERE])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn();
    let mut asked = started.ok()?;
    let (said, heard) = std::sync::mpsc::channel();
    if let Some(mut out) = asked.stdout.take() {
        std::thread::spawn(move || {
            let mut text = String::new();
            let _ = std::io::Read::read_to_string(&mut out, &mut text);
            let _ = said.send(text);
        });
    }
    let answer = heard.recv_timeout(patience).ok();
    let _ = asked.kill();
    let _ = asked.wait();
    Some(answer?.lines().map(|line| line.trim().to_owned()).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn listed(pid: u32, parent: u32, name: &str) -> Listed {
        Listed {
            pid,
            parent,
            name: name.to_owned(),
        }
    }

    // pwsh (100) with its console's host, `npm run dev` in front (a cmd running node), an older program it let go of, and a
    // stranger that was started by an earlier process of number 100.
    fn terminal() -> Vec<Listed> {
        vec![
            listed(100, 50, "pwsh.exe"),
            listed(101, 100, "conhost.exe"),
            listed(102, 100, "Code.exe"),
            listed(200, 100, "cmd.exe"),
            listed(201, 200, "node.exe"),
            listed(202, 201, "esbuild.exe"),
            listed(300, 100, "svchost.exe"),
        ]
    }
    fn since(pid: u32) -> Option<u64> {
        Some(if pid == 300 { 1 } else { u64::from(pid) })
    }

    #[test]
    fn what_a_shell_runs_is_the_newest_it_started_and_never_its_consoles_own() {
        let table = terminal();
        let pids = |found: Vec<&Listed>| found.iter().map(|one| one.pid).collect::<Vec<_>>();
        assert_eq!(pids(started_by(&table, 100, since)), [102, 200]);
        assert!(started_by(&table, 202, since).is_empty());
        // At its prompt, and once it is gone.
        assert!(started_by(&table[..2], 100, since).is_empty());
        assert!(started_by(&table, 100, |_| None).is_empty());
    }

    #[test]
    fn ending_it_takes_what_it_started_and_spares_the_shell() {
        assert_eq!(tree(&terminal(), 200, since), [200, 201, 202]);
    }

    #[test]
    fn a_program_with_windows_of_its_own_says_so_in_its_file() {
        let program = |subsystem: u16| {
            let mut file = vec![0u8; 512];
            file[..2].copy_from_slice(b"MZ");
            file[0x3c..0x40].copy_from_slice(&128u32.to_le_bytes());
            file[128..132].copy_from_slice(b"PE\0\0");
            file[128 + 92..128 + 94].copy_from_slice(&subsystem.to_le_bytes());
            file
        };
        assert!(windowed(&program(2)));
        assert!(!windowed(&program(3)));
        assert!(!windowed(b"#!/bin/sh"));
        assert!(!windowed(&program(2)[..150]));
    }

    #[test]
    fn a_program_is_named_without_its_ending() {
        assert_eq!(shown("node.exe"), "node");
        assert_eq!(shown("PING.EXE"), "PING");
        assert_eq!(shown("sh"), "sh");
    }

    #[cfg(windows)]
    #[test]
    fn a_process_that_got_the_number_of_one_that_went_is_left_alone() {
        let mut child = std::process::Command::new("ping")
            .args(["-n", "30", "127.0.0.1"])
            .stdout(std::process::Stdio::null())
            .spawn()
            .unwrap();
        let started = system::since(child.id()).unwrap();
        system::terminate(child.id(), started - 1);
        std::thread::sleep(std::time::Duration::from_millis(500));
        let spared = child.try_wait().unwrap().is_none();
        system::terminate(child.id(), started);
        let ended = child.wait().unwrap();
        assert!(spared);
        assert_eq!(ended.code(), Some(1));
    }

    /// The question a distro is asked, put to this Linux: a shell on a terminal of its own, at its prompt and then with a
    /// program in front.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_distro_names_the_terminals_that_run_something() {
        use portable_pty::{CommandBuilder, PtySize};
        use std::io::Write;
        let name = format!("probe-{}", std::process::id());
        let pair = portable_pty::native_pty_system()
            .openpty(PtySize::default())
            .unwrap();
        let mut command = CommandBuilder::new("bash");
        command.args(["--norc", "-i"]);
        command.env(crate::shell::NAMED, &name);
        let mut child = pair.slave.spawn_command(command).unwrap();
        let mut typed = pair.master.take_writer().unwrap();
        let mut output = pair.master.try_clone_reader().unwrap();
        std::thread::spawn(move || std::io::copy(&mut output, &mut std::io::sink()));
        let busy = || {
            let said = std::process::Command::new("sh")
                .args(["-c", BUSY_THERE])
                .output()
                .unwrap();
            String::from_utf8_lossy(&said.stdout)
                .lines()
                .any(|line| line == name)
        };
        let becomes = |wanted: bool| {
            let started = std::time::Instant::now();
            while busy() != wanted {
                assert!(
                    started.elapsed() < std::time::Duration::from_secs(10),
                    "never {wanted}"
                );
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
        };
        becomes(false);
        typed.write_all(b"sleep 30\n").unwrap();
        becomes(true);
        typed.write_all(b"\x03").unwrap();
        becomes(false);
        let _ = child.kill();
        let _ = child.wait();
    }
}
