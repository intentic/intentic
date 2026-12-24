use std::path::Path;

use sha2::{Digest, Sha256};

/// One error type for the whole binary: a message for a person at a terminal. Every failure path here ends
/// in prose (the flows are interactive installers, not a library), so carrying anything richer than the
/// sentence would only be unwrapped again at the one place it is printed — main, which exits 1 with it.
#[derive(Debug)]
pub struct Fail(pub String);

pub type Result<T> = std::result::Result<T, Fail>;

impl<E: std::fmt::Display> From<E> for Fail {
    fn from(err: E) -> Self {
        Fail(err.to_string())
    }
}

/// `bail!("…")` — stop the flow with a message. The scripts' `echo "error: …" >&2; exit 1`, as a Result.
macro_rules! bail {
    ($($arg:tt)*) => {
        return Err(crate::util::Fail(format!($($arg)*)))
    };
}
pub(crate) use bail;

/* A PHASE OF THE FLOW, ANNOUNCED ONCE — prose for the terminal, and a name for anything watching. */
pub fn step(phase: intentic_ic_client::SetupPhase, message: &str) {
    crate::ui::step(phase.id(), message);
}

/// "1 sandbox" / "3 sandboxes"; sibilant endings (s, x, z, ch, sh) take -es. Mirrors `plural` in
/// @intentic/base/format, so the Rust and TypeScript tools count the same things the same way. `(s)` is not a
/// number a person reads, and the one place it appeared most was a permanent-delete confirmation.
pub fn plural(count: usize, one: &str) -> String {
    if count == 1 {
        return format!("{count} {one}");
    }
    let sibilant = ["s", "x", "z", "ch", "sh"]
        .iter()
        .any(|ending| one.ends_with(ending));
    format!("{count} {one}{}", if sibilant { "es" } else { "s" })
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(64);
    for byte in digest {
        hex.push_str(&format!("{byte:02x}"));
    }
    hex
}

/// Standard base64 with padding, one unwrapped line — how a definition file rides the run contract's argv
/// (`--definition-b64`, decoded by @intentic/sandbox-run into SANDBOX_DEFINITION_SEED). Hand-rolled for the
/// binary-size reason the Cargo.toml states: twenty lines against a crate every bootstrap shim re-downloads.
pub fn base64(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b = [
            chunk[0],
            *chunk.get(1).unwrap_or(&0),
            *chunk.get(2).unwrap_or(&0),
        ];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        out.push(ALPHABET[(n >> 18) as usize & 63] as char);
        out.push(ALPHABET[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 {
            ALPHABET[(n >> 6) as usize & 63] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            ALPHABET[n as usize & 63] as char
        } else {
            '='
        });
    }
    out
}

/// The per-sandbox slug the connect token derives when no explicit subdomain/hostname names it:
/// sha256(token) truncated to 12 hex chars — the same key the public hostname uses (sandbox-<id>.<zone>),
/// derived identically everywhere or a flow targets someone else's container/volumes.
pub fn slug_from_token(token: &str) -> String {
    sha256_hex(token.as_bytes())[..12].to_string()
}

/// The slug a hostname names a sandbox by: its first label, lowercased as DNS reads it; None for an empty label. What
/// `ic sandbox connect` names a container by when the platform gave the sandbox a public hostname, and what the
/// launcher and the machine agent address it by (sandbox-run's `slugOfHostname`): one rule, the same vectors in
/// names.fixture.json. Pure.
pub fn slug_of_hostname(hostname: &str) -> Option<String> {
    let label = hostname.split('.').next().unwrap_or("").to_lowercase();
    (!label.is_empty()).then_some(label)
}

/// `YYYYmmdd-HHMMSS` (UTC) for log-file names. Hand-derived from the epoch (Howard Hinnant's
/// civil-from-days) rather than pulling a date crate for one filename; UTC on purpose — the name only has
/// to sort and be readable, and local-offset lookup is the part of every date crate that grows platform hair.
pub fn timestamp() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or(0);
    let (year, month, day, hour, minute, second) = civil(secs);
    format!("{year:04}{month:02}{day:02}-{hour:02}{minute:02}{second:02}")
}

/// An epoch-milliseconds moment as a person reads it in a sentence ("2026-10-05 22:45 UTC"): what ic says when it
/// names when something last happened (a keeper falling silent, a run of restarts). UTC for the reason `timestamp`
/// gives. Pure.
pub fn utc_minute(ms: u64) -> String {
    let (year, month, day, hour, minute, _) = civil(ms / 1000);
    format!("{year:04}-{month:02}-{day:02} {hour:02}:{minute:02} UTC")
}

/// An epoch-milliseconds moment as ISO-8601 in UTC ("2026-10-05T22:45:07.123Z"): what a program reads, in the files
/// ic leaves for the sandbox and at the head of each line of its own logs. Pure.
pub fn iso_utc(ms: u64) -> String {
    let (year, month, day, hour, minute, second) = civil(ms / 1000);
    format!(
        "{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{:03}Z",
        ms % 1000
    )
}

/// Epoch seconds as (year, month, day, hour, minute, second), UTC. Pure.
fn civil(secs: u64) -> (i64, i64, i64, u64, u64, u64) {
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let (hour, minute, second) = (rem / 3600, (rem % 3600) / 60, rem % 60);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if month <= 2 { year + 1 } else { year };
    (year, month, day, hour, minute, second)
}

/// NAME=VALUE pairs, NUL-framed — the framing the run contract reads on stdin. NUL and not newline because
/// HOST_SSH_KEY is a multi-line private key: line framing re-splits it, which is the incident that made the
/// scripts adopt `printf '%s=%s\0'` in the first place. Empty values are dropped CALLER-side (an empty
/// secret would shadow the workspace .env the user writes later), matching connect.sh's env_pairs block.
pub fn nul_frame(pairs: &[(&str, &str)]) -> Vec<u8> {
    let mut framed = Vec::new();
    for (name, value) in pairs {
        framed.extend_from_slice(name.as_bytes());
        framed.push(b'=');
        framed.extend_from_slice(value.as_bytes());
        framed.push(0);
    }
    framed
}

/// Parse `KEY=value` lines (the setup-code claim, a container's environment) into a lookup. First
/// occurrence wins, mirroring how the scripts' `sed -n 's/^KEY=//p' | head -1` reads.
pub fn kv_lines(text: &str) -> impl Fn(&str) -> Option<String> + '_ {
    move |key: &str| {
        text.lines().find_map(|line| {
            line.strip_prefix(key)
                .and_then(|rest| rest.strip_prefix('='))
                .map(str::to_string)
        })
    }
}

/* WAITING ON THE EVENT RATHER THAN LOOKING ON A TIMER. Two shapes recur across the flows: waiting for another process to
let go of a file lock, and beating a heartbeat on a thread of its own while the work it vouches for runs. Both used to
wake on a timer to look (a `try_lock` every two seconds, a stop flag every second or less); these sleep in a blocking
call until the event itself, or the caller's own deadline, wakes them. */

/// `file`'s exclusive lock, waited for on a thread of its own that blocks in `lock()`: the holder's release wakes it,
/// where a `try_lock` loop heard it only at its next look. `look` runs every `every` while the wait lasts (progress to
/// draw, a stall or a deadline to judge) and answers false to give up. Ok(Some) holds the lock: a handle onto the same
/// open file (`try_clone`), which is what took it, so dropping or unlocking it lets the lock go. Ok(None) once `look`
/// gave up: the thread left behind lets the lock go the moment it gets it. Err when the filesystem cannot lock at all.
pub fn lock_waiting(
    file: &std::fs::File,
    every: std::time::Duration,
    look: &mut dyn FnMut() -> bool,
) -> std::io::Result<Option<std::fs::File>> {
    use std::sync::mpsc::RecvTimeoutError;
    let waiter = file.try_clone()?;
    let (taken, take) = std::sync::mpsc::channel::<std::io::Result<std::fs::File>>();
    std::thread::spawn(move || {
        let got = waiter.lock().map(|()| waiter);
        // Nobody waits any more: the lock it just took goes again rather than with the process.
        if let Err(std::sync::mpsc::SendError(Ok(file))) = taken.send(got) {
            let _ = file.unlock();
        }
    });
    // allow(product-polling): the caller's own clock while it waits (a progress line, a stall, its deadline); the release itself wakes the wait.
    loop {
        match take.recv_timeout(every) {
            Ok(got) => return got.map(Some),
            Err(RecvTimeoutError::Timeout) => {
                if !look() {
                    return Ok(None);
                }
            }
            Err(RecvTimeoutError::Disconnected) => {
                return Err(std::io::Error::other("the lock's waiter ended"))
            }
        }
    }
}

/// `beat` every `every`, on a thread of its own, until the pulse is stopped (or dropped) or `beat` answers false. The
/// thread sleeps in a channel receive whose timeout is the beat, so a stop is heard at once and nothing wakes between
/// beats.
pub struct Pulse {
    stop: Option<std::sync::mpsc::Sender<()>>,
    handle: Option<std::thread::JoinHandle<()>>,
}

impl Pulse {
    pub fn start(
        every: std::time::Duration,
        mut beat: impl FnMut() -> bool + Send + 'static,
    ) -> Pulse {
        let (stop, stopped) = std::sync::mpsc::channel::<()>();
        let handle = std::thread::spawn(move || {
            // allow(product-polling): a heartbeat, the lease other processes read as this run still being alive; it ends the moment its run stops it.
            while let Err(std::sync::mpsc::RecvTimeoutError::Timeout) = stopped.recv_timeout(every)
            {
                if !beat() {
                    return;
                }
            }
        });
        Pulse {
            stop: Some(stop),
            handle: Some(handle),
        }
    }

    /// Idempotent. Returns once the thread has ended, so no beat lands after it: a beat under way finishes first.
    pub fn stop(&mut self) {
        drop(self.stop.take());
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
    }
}

impl Drop for Pulse {
    fn drop(&mut self) {
        self.stop();
    }
}

/// How long ago `path` was last written, a folder counting what is directly in it. None when that cannot be read, or lies
/// in the future.
pub fn untouched_for(path: &std::path::Path) -> Option<std::time::Duration> {
    let written = |path: &std::path::Path| std::fs::metadata(path).and_then(|meta| meta.modified());
    let mut newest = written(path).ok()?;
    for entry in std::fs::read_dir(path).into_iter().flatten().flatten() {
        newest = newest.max(written(&entry.path()).ok()?);
    }
    newest.elapsed().ok()
}

/// Remove a file or a folder of ours that nothing reads any more, and answer the bytes it held: 0 when it would not go.
/// A dry run only counts them.
pub fn reclaim(path: &std::path::Path, dry_run: bool) -> u64 {
    let folder = path.is_dir();
    let bytes = if folder {
        crate::engine::leave::folder_bytes(path).unwrap_or(0)
    } else {
        std::fs::metadata(path).map_or(0, |meta| meta.len())
    };
    let gone = dry_run
        || if folder {
            std::fs::remove_dir_all(path).is_ok()
        } else {
            std::fs::remove_file(path).is_ok()
        };
    if gone {
        bytes
    } else {
        0
    }
}

/// A loopback port that refuses every connection for as long as this is held: the near end of a connection kept open,
/// so nothing listens there and the system gives it to nobody else. One bound and let go can be handed straight to the
/// next listener, a parallel test's or the asker's own.
#[cfg(test)]
pub struct RefusingPort {
    near: std::net::TcpStream,
    _far: std::net::TcpListener,
}

#[cfg(test)]
impl RefusingPort {
    pub fn hold() -> RefusingPort {
        let far = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let near = std::net::TcpStream::connect(far.local_addr().unwrap()).unwrap();
        RefusingPort { near, _far: far }
    }

    pub fn port(&self) -> u16 {
        self.near.local_addr().unwrap().port()
    }
}

/// Write `body` at `path` with `mode` (on Unix): into a file beside it, then renamed over it, so a read-only key from
/// an earlier run is replaced rather than refused.
pub fn write_whole(path: &Path, body: &[u8], mode: u32) -> Result<()> {
    use std::io::Write as _;
    let parent = path
        .parent()
        .ok_or_else(|| Fail(format!("{} has no folder", path.display())))?;
    let fail = |err: std::io::Error| Fail(format!("could not write {}: {err}", path.display()));
    let mut file = tempfile::NamedTempFile::new_in(parent).map_err(fail)?;
    file.write_all(body).map_err(fail)?;
    file.as_file().sync_all().map_err(fail)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        file.as_file()
            .set_permissions(std::fs::Permissions::from_mode(mode))
            .map_err(fail)?;
    }
    #[cfg(not(unix))]
    let _ = mode;
    file.persist(path).map_err(|err| fail(err.error))?;
    Ok(())
}

/// A text from somebody else without the characters a terminal acts on. Pure.
pub fn visible(text: &str) -> String {
    text.chars().filter(|c| !c.is_control()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The run contract's own record of these digests and slugs (`@intentic/sandbox-run`'s names.fixture.json), which the
    /// contract's `sandboxIdFromToken`, the browser's `sandboxIdOfToken` and `slugOfHostname` are held to as well.
    const SHARED: &str = include_str!("../../../_shared/sandbox-run/src/names.fixture.json");

    fn shared() -> serde_json::Value {
        serde_json::from_str(SHARED).expect("JSON")
    }

    #[test]
    fn slug_matches_the_scripts_derivation() {
        // printf '%s' token | sha256sum | cut -c1-12
        assert_eq!(slug_from_token("token"), "3c469e9d6c58");
        assert_eq!(slug_from_token("token").len(), 12);
    }

    #[test]
    fn the_slug_of_every_token_in_the_shared_record_is_the_one_the_other_languages_derive() {
        let shared = shared();
        let vectors = shared["sandboxIds"]["vectors"].as_array().expect("vectors");
        assert!(vectors.len() >= 4, "the record holds the vectors it should");
        for vector in vectors {
            let token = vector["token"].as_str().expect("token");
            assert_eq!(slug_from_token(token), vector["id"].as_str().expect("id"));
        }
    }

    #[test]
    fn the_slug_of_every_hostname_in_the_shared_record_is_the_one_the_launcher_addresses_it_by() {
        let shared = shared();
        let vectors = shared["hostnameSlugs"]["vectors"]
            .as_array()
            .expect("vectors");
        assert!(vectors.len() >= 5, "the record holds the vectors it should");
        for vector in vectors {
            let hostname = vector["hostname"].as_str().expect("hostname");
            assert_eq!(
                slug_of_hostname(hostname).as_deref(),
                vector["slug"].as_str(),
                "{hostname}"
            );
        }
    }

    #[test]
    fn timestamps_are_sortable_and_shaped() {
        let stamp = timestamp();
        assert_eq!(stamp.len(), 15);
        assert_eq!(stamp.as_bytes()[8], b'-');
        assert!(stamp[..8].chars().all(|c| c.is_ascii_digit()));
    }

    #[test]
    fn a_moment_reads_as_a_utc_minute() {
        assert_eq!(utc_minute(0), "1970-01-01 00:00 UTC");
        // 2026-10-05T22:45:30Z
        assert_eq!(utc_minute(1_791_240_330_000), "2026-10-05 22:45 UTC");
        assert_eq!(utc_minute(951_782_400_000), "2000-02-29 00:00 UTC");
        assert_eq!(iso_utc(1_791_240_330_007), "2026-10-05T22:45:30.007Z");
        assert_eq!(iso_utc(0), "1970-01-01T00:00:00.000Z");
    }

    #[test]
    fn nul_framing_survives_multiline_values() {
        let key = "-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END-----";
        let framed = nul_frame(&[("HOST_SSH_KEY", key), ("ZONE", "example.com")]);
        let parts: Vec<&[u8]> = framed
            .split(|byte| *byte == 0)
            .filter(|part| !part.is_empty())
            .collect();
        assert_eq!(parts.len(), 2);
        assert_eq!(parts[0], format!("HOST_SSH_KEY={key}").as_bytes());
    }

    #[test]
    fn kv_lines_reads_first_occurrence_and_exact_keys() {
        let lookup_in =
            "TUNNEL_TOKEN=abc\nSANDBOX_HOSTNAME=sandbox-1.example.com\nTUNNEL_TOKEN=second\n";
        let lookup = kv_lines(lookup_in);
        assert_eq!(lookup("TUNNEL_TOKEN").as_deref(), Some("abc"));
        assert_eq!(
            lookup("SANDBOX_HOST"),
            None,
            "prefix of a key must not match it"
        );
        assert_eq!(lookup("MISSING"), None);
    }

    /// Vectors from RFC 4648 §10, plus a two-byte tail: the encoder feeds SANDBOX_DEFINITION_SEED, where a
    /// wrong padding character is a seed the daemon silently fails to decode at boot.
    #[test]
    fn base64_matches_rfc_4648() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
        assert_eq!(base64(b"foobar"), "Zm9vYmFy");
        assert_eq!(base64(b"schemaVersion = 1\n"), "c2NoZW1hVmVyc2lvbiA9IDEK");
    }

    #[test]
    fn a_lock_wait_is_woken_by_the_release_itself_not_by_a_look() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("x.lock");
        let open = || {
            std::fs::OpenOptions::new()
                .create(true)
                .truncate(false)
                .write(true)
                .open(&path)
                .expect("open")
        };
        let holder = open();
        holder.lock().expect("the first handle takes it");
        let waiting = open();
        let (sent, got) = std::sync::mpsc::channel();
        let wait = std::thread::spawn(move || {
            let mut looks = 0;
            // A look an hour away: only the release can end this wait in time.
            let held = lock_waiting(&waiting, std::time::Duration::from_secs(3600), &mut || {
                looks += 1;
                true
            });
            let _ = sent.send(());
            (held.expect("lockable"), looks)
        });
        assert!(
            got.recv_timeout(std::time::Duration::from_millis(200))
                .is_err(),
            "it waits while the lock is held"
        );
        holder.unlock().expect("unlock");
        let (held, looks) = wait.join().expect("the wait ends");
        assert!(held.is_some());
        assert_eq!(looks, 0);
        // The handle it answered holds the lock: another open is refused until it goes.
        assert!(matches!(
            open().try_lock(),
            Err(std::fs::TryLockError::WouldBlock)
        ));
    }

    #[test]
    fn a_lock_wait_given_up_by_its_look_answers_none_and_never_keeps_the_lock() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("x.lock");
        let open = || {
            std::fs::OpenOptions::new()
                .create(true)
                .truncate(false)
                .write(true)
                .open(&path)
                .expect("open")
        };
        let holder = open();
        holder.lock().expect("the first handle takes it");
        let waiting = open();
        let gave_up = lock_waiting(&waiting, std::time::Duration::from_millis(10), &mut || {
            false
        })
        .expect("lockable");
        assert!(gave_up.is_none());
        drop(waiting);
        holder.unlock().expect("unlock");
        // The waiter left behind takes the lock as it comes free and lets it go at once.
        let (taken, take) = std::sync::mpsc::channel();
        let again = open();
        std::thread::spawn(move || {
            let _ = taken.send(again.lock().is_ok());
        });
        assert_eq!(
            take.recv_timeout(std::time::Duration::from_secs(10)),
            Ok(true)
        );
    }

    #[test]
    fn a_pulse_beats_until_stopped_and_never_after() {
        let beats = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let counted = std::sync::Arc::clone(&beats);
        let (beat, heard) = std::sync::mpsc::channel();
        let mut pulse = Pulse::start(std::time::Duration::from_millis(5), move || {
            counted.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            let _ = beat.send(());
            true
        });
        for _ in 0..3 {
            heard
                .recv_timeout(std::time::Duration::from_secs(10))
                .expect("a beat");
        }
        pulse.stop();
        let stopped_at = beats.load(std::sync::atomic::Ordering::SeqCst);
        assert!(stopped_at >= 3);
        // The thread has ended: its sender is gone, so nothing more can arrive.
        while heard.try_recv().is_ok() {}
        assert!(matches!(
            heard.recv_timeout(std::time::Duration::from_millis(50)),
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected)
        ));
        assert_eq!(beats.load(std::sync::atomic::Ordering::SeqCst), stopped_at);
    }

    #[test]
    fn a_pulse_whose_beat_says_stop_ends_by_itself() {
        let (beat, heard) = std::sync::mpsc::channel();
        let _pulse = Pulse::start(std::time::Duration::from_millis(1), move || {
            let _ = beat.send(());
            false
        });
        heard
            .recv_timeout(std::time::Duration::from_secs(10))
            .expect("one beat");
        assert!(matches!(
            heard.recv_timeout(std::time::Duration::from_secs(10)),
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected)
        ));
    }

    #[test]
    fn a_text_from_somebody_else_does_not_drive_the_terminal() {
        assert_eq!(
            visible("Wo\u{1b}[2Jrk\n\u{9b}1m \u{105}"),
            "Wo[2Jrk1m \u{105}"
        );
    }

    #[test]
    fn a_count_that_rounds_to_a_thousand_is_one_of_the_next_unit() {
        assert_eq!(human_bytes(999_900), "999.9 KB");
        assert_eq!(human_bytes(999_999), "1.0 MB");
        assert_eq!(human_bytes(999_999_999), "1.0 GB");
        assert_eq!(human_bytes(1_999_999_999_999_999), "2000.0 TB");
    }

    /// The same rule as `plural` in @intentic/base/format: one tool's count must not read differently from
    /// another's for the same number.
    #[test]
    fn plural_agrees_with_the_typescript_helper() {
        assert_eq!(plural(1, "sandbox"), "1 sandbox");
        assert_eq!(plural(0, "sandbox"), "0 sandboxes");
        assert_eq!(plural(3, "sandbox"), "3 sandboxes");
        assert_eq!(plural(2, "other sandbox"), "2 other sandboxes");
        assert_eq!(plural(2, "network"), "2 networks");
        assert_eq!(plural(2, "patch"), "2 patches");
    }
}

/// A count of bytes as a person reads it: `117.7 MB`, `1.2 GB`. Pure.
pub fn human_bytes(bytes: u64) -> String {
    const UNITS: [&str; 5] = ["bytes", "KB", "MB", "GB", "TB"];
    let mut value = bytes as f64;
    let mut unit = 0;
    while value >= 1000.0 && unit < UNITS.len() - 1 {
        value /= 1000.0;
        unit += 1;
    }
    if unit == 0 {
        return format!("{bytes} bytes");
    }
    let said = format!("{value:.1}");
    // 999.95 and up rounds to a thousand of its unit, which is one of the next.
    match UNITS.get(unit + 1) {
        Some(next) if said == "1000.0" => format!("1.0 {next}"),
        _ => format!("{said} {}", UNITS[unit]),
    }
}
