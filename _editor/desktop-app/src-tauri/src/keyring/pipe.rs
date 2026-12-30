//! The Passwords app's plain reads, asked on the keyring's own pipe instead of through a run of `intentic-machine`.
//!
//! The agent is a 90 MB bundle that costs about 0.65 s of CPU to start, whatever it is asked: measured on an Ubuntu
//! 24.04 VM (2026-12-04), `keyring app activity` took 0.59 s user and 0.06 s sys and `--version` the same. The Passwords
//! page asked two of those every 5 s (`activity` and `needs`, src/passwords/tauriEvents.ts), a quarter of a core for as
//! long as it was open. The same two questions on the pipe answered in under 2 ms. For the ops below `keyring app` adds
//! nothing: it parses the app's input, asks the pipe `{"op":…}` with that input beside it, and prints the keyring's
//! answer (the machine agent's keyring/app-commands.ts, `keyring list` in commands.ts). So the same request goes to the
//! same pipe from here, and an `ok: true` answer is handed to the page as it came, the line the agent would have
//! printed. Anything else (no pipe, a refusal, an answer that is not one JSON object, nothing in time) falls back to the
//! agent, so a refusal keeps the agent's wording and a keyring this cannot reach is no worse off than before. Nothing
//! here carries a value: only the reads that answer names, rules and records.

use std::io::{Read, Write};
use std::time::{Duration, Instant};

/// The `keyring app` ops the agent only relays. A change, and every read the agent composes (`sources` asks twice and
/// merges), stays with the agent.
const RELAYED: &[&str] = &[
    "activity",
    "needs",
    "settings",
    "history",
    "recently-deleted",
];

/// How long the pipe gets before the agent is asked instead. These reads ask nobody and answer in milliseconds.
const LIMIT: Duration = Duration::from_secs(5);

/// The longest answer read, the keyring client's own cap (protocol.ts `KEYRING_LINE_MAX`).
const LINE_MAX: usize = 16 * 1024 * 1024;

/// The pipe request for `keyring app <op>` with `input`: the op beside the app's own fields. None for an op the agent
/// does more for, or an input that is not an object. Pure.
pub fn app_request(op: &str, input: &serde_json::Value) -> Option<String> {
    if !RELAYED.contains(&op) {
        return None;
    }
    let mut request = serde_json::Map::new();
    request.insert("op".to_string(), op.into());
    for (key, value) in input.as_object()? {
        if key != "op" {
            request.insert(key.clone(), value.clone());
        }
    }
    Some(serde_json::Value::Object(request).to_string())
}

/// `keyring list`'s pipe request.
pub const LIST: &str = r#"{"op":"list"}"#;

/// The keyring's answer, when the page can take it as it is: one JSON object saying `ok: true`. Pure.
fn taken(line: &str) -> Option<String> {
    let line = line.trim();
    let value: serde_json::Value = serde_json::from_str(line).ok()?;
    (value.get("ok") == Some(&serde_json::Value::Bool(true))).then(|| line.to_string())
}

/// Read up to the first newline, as the keyring's client does: None at an end before one, past the cap, or past
/// `deadline` (each read is held to the stream's own timeout as well).
fn read_line(stream: &mut impl Read, deadline: Instant) -> Option<String> {
    let mut held = Vec::new();
    let mut chunk = [0u8; 8192];
    loop {
        let read = stream.read(&mut chunk).ok()?;
        if read == 0 {
            return None;
        }
        held.extend_from_slice(&chunk[..read]);
        if let Some(end) = held.iter().position(|byte| *byte == b'\n') {
            held.truncate(end);
            return String::from_utf8(held).ok();
        }
        if held.len() > LINE_MAX || Instant::now() > deadline {
            return None;
        }
    }
}

/// Where the keyring answers for `home`'s account: a socket in its own 0700 directory (the keyring's address.ts), or the
/// system's own on Intentic OS.
#[cfg(unix)]
fn socket_path(home: &str) -> std::path::PathBuf {
    let of_system = std::path::Path::new(super::SYSTEM_DOOR);
    if crate::machine::is_intentic_os() && of_system.exists() {
        return of_system.to_path_buf();
    }
    std::path::Path::new(home)
        .join(".intentic")
        .join("keyring")
        .join("keyring.sock")
}

/// The keyring's named pipe for `user`: its name carries the first 12 hex digits of a SHA-256 of the user's name in
/// lower case, so two people on one computer never reach each other's (the keyring's address.ts). Pure.
#[cfg_attr(not(windows), allow(dead_code))]
fn pipe_name(user: &str) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(user.to_lowercase().as_bytes());
    let tag: String = digest
        .iter()
        .take(6)
        .map(|byte| format!("{byte:02x}"))
        .collect();
    format!(r"\\.\pipe\intentic-keyring-{tag}")
}

/// `request` asked on this account's keyring pipe; its answer when the page can take it as it is.
#[cfg(unix)]
pub fn ask(request: &str) -> Option<String> {
    use std::os::unix::net::UnixStream;
    let home = std::env::var("HOME").ok()?;
    let mut stream = UnixStream::connect(socket_path(&home)).ok()?;
    stream.set_read_timeout(Some(LIMIT)).ok()?;
    stream.set_write_timeout(Some(LIMIT)).ok()?;
    let deadline = Instant::now() + LIMIT;
    stream.write_all(format!("{request}\n").as_bytes()).ok()?;
    taken(&read_line(&mut stream, deadline)?)
}

/// `request` asked on this account's keyring pipe; its answer when the page can take it as it is. A pipe handle has no
/// read timeout, so the exchange runs on a thread of its own and is given up at the limit; the thread ends when the
/// keyring answers or closes the pipe.
#[cfg(windows)]
pub fn ask(request: &str) -> Option<String> {
    let user = std::env::var("USERNAME").ok()?;
    let mut pipe = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(pipe_name(&user))
        .ok()?;
    let request = format!("{request}\n");
    let deadline = Instant::now() + LIMIT;
    let (answered, answer) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let line = pipe
            .write_all(request.as_bytes())
            .ok()
            .and_then(|()| read_line(&mut pipe, deadline));
        let _ = answered.send(line);
    });
    taken(&answer.recv_timeout(LIMIT).ok()??)
}

#[cfg(not(any(unix, windows)))]
pub fn ask(_request: &str) -> Option<String> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// The request is what the agent would send: the op with the app's fields, for the relayed reads alone.
    #[test]
    fn a_relayed_read_asks_the_pipe_what_the_agent_would() {
        let request = app_request("activity", &json!({ "limit": 50 })).expect("relayed");
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&request).expect("json"),
            json!({ "op": "activity", "limit": 50 })
        );
        assert_eq!(
            app_request("needs", &json!({})).as_deref(),
            Some(r#"{"op":"needs"}"#)
        );
        // The app's input cannot rename the op.
        assert_eq!(
            app_request("needs", &json!({ "op": "reveal" })).as_deref(),
            Some(r#"{"op":"needs"}"#)
        );
        for op in ["reveal", "copy", "save", "import", "sources", "answer-need"] {
            assert_eq!(app_request(op, &json!({})), None, "{op}");
        }
        assert_eq!(app_request("needs", &json!([])), None);
    }

    /// Only a yes is taken as it came; a refusal goes to the agent, whose words the page shows.
    #[test]
    fn only_a_yes_is_taken_from_the_pipe() {
        assert_eq!(
            taken("{\"pending\":[],\"ok\":true}\r").as_deref(),
            Some("{\"pending\":[],\"ok\":true}")
        );
        assert_eq!(
            taken(r#"{"ok":false,"code":"locked","refusal":"Locked."}"#),
            None
        );
        assert_eq!(taken("not json"), None);
        assert_eq!(taken(r#"{"lines":[]}"#), None);
    }

    #[test]
    fn an_answer_is_read_to_its_first_newline() {
        let deadline = Instant::now() + LIMIT;
        let mut whole: &[u8] = b"{\"ok\":true}\n{\"next\":1}\n";
        assert_eq!(
            read_line(&mut whole, deadline).as_deref(),
            Some("{\"ok\":true}")
        );
        let mut cut: &[u8] = b"{\"ok\":tr";
        assert_eq!(read_line(&mut cut, deadline), None);
    }

    /// The pipe's name as the keyring computes it, for a name it lower-cases first.
    #[test]
    fn the_windows_pipe_carries_the_users_tag() {
        // sha256("ana") begins 24d4b96f58da
        assert_eq!(pipe_name("Ana"), r"\\.\pipe\intentic-keyring-24d4b96f58da");
        assert_eq!(pipe_name("ANA"), pipe_name("ana"));
    }

    #[cfg(unix)]
    #[test]
    fn the_socket_is_in_the_keyrings_own_directory() {
        assert_eq!(
            socket_path("/home/ana"),
            std::path::PathBuf::from("/home/ana/.intentic/keyring/keyring.sock")
        );
    }

    /// The exchange end to end, against a socket answering as the keyring does.
    #[cfg(unix)]
    #[test]
    fn a_read_is_asked_and_answered_on_the_socket() {
        use std::io::BufRead;
        use std::os::unix::net::UnixListener;
        let dir = std::env::temp_dir().join(format!("keyring-pipe-{}", std::process::id()));
        let socket = dir.join(".intentic").join("keyring");
        std::fs::create_dir_all(&socket).expect("dir");
        let listener = UnixListener::bind(socket.join("keyring.sock")).expect("bind");
        let server = std::thread::spawn(move || {
            let (stream, _) = listener.accept().expect("accept");
            let mut asked = String::new();
            std::io::BufReader::new(&stream)
                .read_line(&mut asked)
                .expect("read");
            (&stream)
                .write_all(b"{\"pending\":[],\"ok\":true}\n")
                .expect("write");
            asked
        });
        let mut stream =
            std::os::unix::net::UnixStream::connect(socket_path(dir.to_str().expect("utf-8")))
                .expect("connect");
        stream.write_all(b"{\"op\":\"needs\"}\n").expect("ask");
        let answer = read_line(&mut stream, Instant::now() + LIMIT).expect("answered");
        assert_eq!(
            taken(&answer).as_deref(),
            Some("{\"pending\":[],\"ok\":true}")
        );
        assert_eq!(server.join().expect("server"), "{\"op\":\"needs\"}\n");
        let _ = std::fs::remove_dir_all(dir);
    }
}
