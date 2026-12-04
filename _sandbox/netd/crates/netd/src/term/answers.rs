//! Which of a pane program's queries tmux answers itself (2026-12-04). A program asks its terminal things (where the
//! cursor is, what the terminal is, its colours) by writing an escape sequence and reading the reply as input. tmux, the
//! pane's real terminal, answers some of them, and control mode forwards every raw query to the browser's xterm too,
//! which answers each one it knows: where tmux had answered already, that second reply reached the program late, as if
//! typed. So every tmux session's socket names the queries tmux answers (browser-wire's `answers`), and the editor leaves
//! exactly those unanswered (`terminalQueryReplies.ts`).
//!
//! Which they are depends on the tmux release and its build (3.5a answers device attributes, device status, cursor
//! position and the foreground and background colours; later releases answer mode and status reports too), so the
//! installed tmux is asked, once per netd, rather than a table keyed on `tmux -V`. The probe runs a throwaway server with
//! a control client attached, as netd's own are, whose pane writes each query followed by a primary device attributes
//! query (DA1, which every tmux answers) and keeps what it reads back. tmux answers in order, so whatever arrives
//! between two DA1 replies is its answer to the query between them. (Rejected: stripping the queries out of `%output`
//! in netd, which would mean a second escape-sequence parser on the hot path, kept in step with xterm's.)

use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use tokio::process::Command;

use super::Tmux;

// DEC private modes xterm answers a mode request for, and 2031, which tmux 3.6 reports by name. xterm answers a request
// for any mode, so these are the ones a tmux that answers only the modes it knows is known to report.
const DEC_MODES: [u16; 26] = [
    1, 3, 6, 7, 8, 9, 12, 25, 45, 47, 66, 67, 1000, 1002, 1003, 1004, 1005, 1006, 1015, 1016, 1047,
    1048, 1049, 2004, 2026, 2031,
];

// ANSI modes xterm reports on.
const ANSI_MODES: [u16; 4] = [2, 4, 12, 20];

// Status strings (DECRQSS) xterm reports on.
const STATUS_STRINGS: [&str; 5] = ["\"q", "\"p", "r", "m", " q"];

// A mode and a status string no terminal implements: tmux answering one answers every request of its kind (3.7 reports
// every mode, known or not; 3.6 every status string), which the editor reads as `*`.
const UNKNOWN_MODE: u16 = 9999;
const UNKNOWN_STATUS: &str = "zz";

// The query between the others, and its name: whenever the probe reads back as many replies as it wrote queries, DA1 is
// one tmux answers.
const SENTINEL: &[u8] = b"\x1b[c";
const SENTINEL_NAME: &str = "da1";

// A probe takes well under a tenth of this; past it, nothing is known.
const PATIENCE: Duration = Duration::from_secs(2);

// How often the probe looks again for the control client and the replies.
const POLL: Duration = Duration::from_millis(20);

// Cleanup after a probe has its own bound, so a hung tmux never holds an attach.
const CLEANUP_PATIENCE: Duration = Duration::from_secs(1);

/// Every query xterm answers, by the name the editor reads it as, in the order the probe writes them.
fn queries() -> Vec<(String, Vec<u8>)> {
    let csi = |body: &str| format!("\x1b[{body}").into_bytes();
    let mut queries = vec![
        ("da2".to_owned(), csi(">c")),
        ("dsr:5".to_owned(), csi("5n")),
        ("dsr:6".to_owned(), csi("6n")),
        ("dsr:?6".to_owned(), csi("?6n")),
    ];
    for mode in ANSI_MODES {
        queries.push((format!("decrqm:{mode}"), csi(&format!("{mode}$p"))));
    }
    queries.push(("decrqm:*".to_owned(), csi(&format!("{UNKNOWN_MODE}$p"))));
    for mode in DEC_MODES {
        queries.push((format!("decrqm:?{mode}"), csi(&format!("?{mode}$p"))));
    }
    queries.push(("decrqm:?*".to_owned(), csi(&format!("?{UNKNOWN_MODE}$p"))));
    for name in STATUS_STRINGS {
        queries.push((
            format!("decrqss:{name}"),
            format!("\x1bP$q{name}\x1b\\").into_bytes(),
        ));
    }
    queries.push((
        "decrqss:*".to_owned(),
        format!("\x1bP$q{UNKNOWN_STATUS}\x1b\\").into_bytes(),
    ));
    queries.push(("osc:4".to_owned(), b"\x1b]4;1;?\x07".to_vec()));
    for code in [10, 11, 12] {
        queries.push((
            format!("osc:{code}"),
            format!("\x1b]{code};?\x07").into_bytes(),
        ));
    }
    queries
}

/// Where each DA1 reply (`ESC [ ? <digits and ;> c`) starts and ends in what the pane read back.
fn sentinel_replies(read: &[u8]) -> Vec<(usize, usize)> {
    let mut found = Vec::new();
    let mut at = 0;
    while let Some(offset) = read[at..].windows(3).position(|window| window == b"\x1b[?") {
        let start = at + offset;
        let body = start + 3;
        let digits = read[body..]
            .iter()
            .take_while(|byte| byte.is_ascii_digit() || **byte == b';')
            .count();
        if read.get(body + digits) == Some(&b'c') {
            found.push((start, body + digits + 1));
            at = body + digits + 1;
        } else {
            at = body;
        }
    }
    found
}

/// The queries tmux answered, read off what the pane read back after writing each of `names` and a DA1 after it: `da1`
/// and every one whose DA1 was preceded by something. None when fewer DA1 replies came back than queries were written,
/// since then the boundaries cannot be trusted.
fn answered(read: &[u8], names: &[String]) -> Option<Vec<String>> {
    let replies = sentinel_replies(read);
    if replies.len() < names.len() {
        return None;
    }
    let mut answered = vec![SENTINEL_NAME.to_owned()];
    let mut after = 0;
    for (name, (start, end)) in names.iter().zip(replies) {
        if start > after {
            answered.push(name.clone());
        }
        after = end;
    }
    Some(answered)
}

// A word for `sh -c`, quoted whole.
fn quoted(word: &str) -> String {
    format!("'{}'", word.replace('\'', r"'\''"))
}

// The probe's own server, never the box's: its socket is the last `-S`, which tmux takes over any before it.
fn tmux(program: &Tmux, socket: &Path) -> Command {
    let mut command = Command::new(&program.program);
    command
        .arg("-S")
        .arg(socket)
        .arg("-f")
        .arg("/dev/null")
        .env_remove("TMUX")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    command
}

async fn has_client(program: &Tmux, socket: &Path) -> bool {
    let mut listing = tmux(program, socket);
    listing.arg("list-clients").stdout(Stdio::piped());
    listing
        .output()
        .await
        .is_ok_and(|output| !output.stdout.trim_ascii().is_empty())
}

async fn ask(program: &Tmux, dir: &Path, names: &[String]) -> Option<Vec<String>> {
    let socket = dir.join("s");
    let replies = dir.join("replies");
    // Raw mode, so the replies are neither echoed nor held for a line. The pane waits for the control client first: some
    // answers (the colours, since tmux 3.4) are an attached client's.
    let pane = format!(
        "stty raw -echo; {tmux} -S {socket} wait-for go; cat {queries}; exec cat > {replies}",
        tmux = quoted(&program.program.to_string_lossy()),
        socket = quoted(&socket.to_string_lossy()),
        queries = quoted(&dir.join("queries").to_string_lossy()),
        replies = quoted(&replies.to_string_lossy()),
    );
    // `sh` itself, since a single-string command would run through the person's $SHELL.
    let started = tmux(program, &socket)
        .args([
            "new-session",
            "-d",
            "-x",
            "80",
            "-y",
            "24",
            "--",
            "/bin/sh",
            "-c",
        ])
        .arg(&pane)
        .status()
        .await
        .ok()?;
    if !started.success() {
        return None;
    }
    // Lives as long as its stdin is held open, and is killed with the probe.
    let mut client = tmux(program, &socket);
    client.args(["-C", "attach"]).stdin(Stdio::piped());
    let _client = client.spawn().ok()?;
    while !has_client(program, &socket).await {
        tokio::time::sleep(POLL).await;
    }
    let released = tmux(program, &socket)
        .args(["wait-for", "-S", "go"])
        .status()
        .await
        .ok()?;
    if !released.success() {
        return None;
    }
    loop {
        let read = tokio::fs::read(&replies).await.unwrap_or_default();
        if sentinel_replies(&read).len() >= names.len() {
            return answered(&read, names);
        }
        tokio::time::sleep(POLL).await;
    }
}

/// The queries `program`'s tmux answers itself, by the names the editor reads; none when it could not be asked (no
/// tmux, or one that never answered), and then the editor answers every query, as it did before.
pub async fn probe(program: &Tmux) -> Option<Vec<String>> {
    static PROBES: AtomicU64 = AtomicU64::new(0);
    // Short: a Unix socket's path is capped near 108 bytes.
    let dir = std::env::temp_dir().join(format!(
        "netd-answers-{}-{}",
        std::process::id(),
        PROBES.fetch_add(1, Ordering::Relaxed)
    ));
    std::fs::create_dir_all(&dir).ok()?;
    let queries = queries();
    let names: Vec<String> = queries.iter().map(|(name, _)| name.clone()).collect();
    let written: Vec<u8> = queries
        .iter()
        .flat_map(|(_, query)| query.iter().chain(SENTINEL).copied())
        .collect();
    let asked = match std::fs::write(dir.join("queries"), written) {
        Ok(()) => tokio::time::timeout(PATIENCE, ask(program, &dir, &names))
            .await
            .ok()
            .flatten(),
        Err(_) => None,
    };
    let mut ending = tmux(program, &dir.join("s"));
    ending.arg("kill-server");
    let _ = tokio::time::timeout(CLEANUP_PATIENCE, ending.status()).await;
    let _ = std::fs::remove_dir_all(&dir);
    match &asked {
        Some(queries) => tracing::info!(?queries, "the queries tmux answers itself"),
        None => tracing::warn!(
            "could not ask tmux which queries it answers; the editor answers them all"
        ),
    }
    asked
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(names: &[&str]) -> Vec<String> {
        names.iter().map(|name| (*name).to_owned()).collect()
    }

    #[test]
    fn a_query_is_answered_when_something_comes_back_before_the_da1_after_it() {
        // tmux 3.5a: DA2 and DSR answered, a DEC mode report not.
        let read = b"\x1b[>84;0;0c\x1b[?1;2;4c\x1b[0n\x1b[?1;2;4c\x1b[?1;2;4c";
        assert_eq!(
            answered(read, &names(&["da2", "dsr:5", "decrqm:?2004"])),
            Some(names(&["da1", "da2", "dsr:5"]))
        );
    }

    #[test]
    fn fewer_da1_replies_than_queries_is_no_answer_at_all() {
        let read = b"\x1b[0n\x1b[?1;2;4c";
        assert_eq!(answered(read, &names(&["dsr:5", "dsr:6"])), None);
    }

    #[test]
    fn a_da1_reply_is_told_from_other_replies_ending_in_c() {
        // DA2's reply also starts `ESC [` and ends `c`, and a cursor report holds digits and `;`: neither is a boundary.
        assert_eq!(
            sentinel_replies(b"\x1b[>0;276;0c\x1b[1;1R\x1b[?1;2c\x1b[?x\x1b[?6c"),
            vec![(17, 24), (28, 33)]
        );
    }

    #[test]
    fn every_query_has_its_own_name() {
        let queries = queries();
        let mut names: Vec<&str> = queries.iter().map(|(name, _)| name.as_str()).collect();
        names.sort_unstable();
        names.dedup();
        assert_eq!(names.len(), queries.len());
        assert!(!names.contains(&SENTINEL_NAME));
    }

    #[test]
    fn a_word_is_quoted_whole_for_the_shell() {
        assert_eq!(quoted("/tmp/it's here"), r"'/tmp/it'\''s here'");
    }
}
