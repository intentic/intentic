/* A DOWNLOAD THAT SURVIVES THE RESTART IN THE MIDDLE OF IT — the 600 MB Docker Desktop installer and the sandbox
image's 1.8 GB of layers are both fetched before a Windows restart that may come halfway through, and starting either
over is minutes nobody gets back. */

// The bytes go to `<file>.part`, and only a whole file is renamed into place. A later run that finds a `.part` asks the
// server for the rest (`Range`) — and, for a URL whose content can change under it (Docker's "latest installer" URL),
// only for the rest of THE SAME file (`If-Range` with the validator saved beside the part): a server whose file moved
// on answers with all of the new one, which replaces the part rather than being glued onto it. A content-addressed URL
// (a registry blob) is verified by its digest instead, so it needs no validator.

/* A SLOW CONNECTION IS NOT A DEAD ONE. Until 2026-12-10 the agent below set ureq's `timeout_recv_body`, read as a
read timeout; it is a budget for the WHOLE body, so every file that took over a minute failed at the minute, however
fast it was still arriving. On jurek (2026-12-09) `ic docker prepare -y` died that way twice ("the download stopped
early (timeout: receive body)"): once in the engine tarball, once in buildx at 2.5 MB, while curl fetched the same
buildx in 25 seconds. The second run had the whole tarball within 12 seconds of starting, on a fresh connection: the
connections that failed were crawling, not dead. So now: */
// - a connection fails only when it goes QUIET for `STALL` (every wait for a byte is capped, `Stalling` below);
// - a transfer that broke is asked again, from where it got wherever the server resumes, until it has gone a few
//   attempts in a row without a byte (`Patience`), and the error says how far it got;
// - a connection that crawls while the server would resume is swapped for a fresh one, a few times per download,
//   then kept whatever its speed: a line that is simply slow still finishes.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use ureq::unversioned::resolver::DefaultResolver;
use ureq::unversioned::transport::{
    time, Buffers, ConnectionDetails, Connector, DefaultConnector, NextTimeout, Transport,
};

/// How long a download waits for its next byte before the connection counts as dead (cargo's own low-speed window).
const STALL: Duration = Duration::from_secs(30);

/// How a download copes with the connection it gets.
#[derive(Debug, Clone, Copy)]
struct Patience {
    /// No byte for this long: the attempt has stalled. What the agent's `Stalling` enforces; here for the message.
    stall: Duration,
    /// Below this many bytes a second over `slow_window`, a connection is swapped for a fresh one when the server
    /// resumes.
    slow_rate: u64,
    slow_window: Duration,
    /// Fresh connections tried for slowness in one download, before the one it has is kept whatever its speed.
    slow_swaps: u32,
    /// Attempts in a row that bring no byte before the download fails.
    barren: u32,
    /// Attempts in all, however each went.
    attempts: u32,
    /// The pause before asking again: this, times the attempts in a row that brought nothing.
    pause: Duration,
    /// How often `on_read` hears of progress: a chunk is a TLS record (16 KB), and a caller that prints each reading
    /// wrote 14,048 lines for one install on jurek.
    report_every: Duration,
}

const PATIENCE: Patience = Patience {
    stall: STALL,
    slow_rate: 128 * 1024,
    slow_window: Duration::from_secs(20),
    slow_swaps: 3,
    barren: 3,
    attempts: 20,
    pause: Duration::from_secs(2),
    report_every: Duration::from_millis(250),
};

/// A ureq agent for long bodies on whatever connection the user has: no deadline on the call or the body (either would
/// only cap slow connections at "failed"), a connect timeout, and no wait for a byte longer than `STALL`.
pub fn agent() -> ureq::Agent {
    agent_stalling_after(STALL)
}

fn agent_stalling_after(stall: Duration) -> ureq::Agent {
    let config = ureq::Agent::config_builder()
        .timeout_global(None)
        .timeout_connect(Some(Duration::from_secs(30)))
        .build();
    ureq::Agent::with_parts(
        config,
        DefaultConnector::default().chain(StallAfter(stall)),
        DefaultResolver::default(),
    )
}

/// The connection's half of a stall, chained after ureq's own connectors (TCP, TLS, proxies): every wait for bytes,
/// and to send them, lasts at most this long, so a connection fails that long after its LAST byte, however long the
/// whole body takes. ureq has no setting for it (`timeout_recv_body` is the whole body's budget), hence a transport,
/// on ureq's `unversioned` API: semver does not cover it, so a ureq update that changes it stops this build.
#[derive(Debug)]
struct StallAfter(Duration);

impl Connector<Box<dyn Transport>> for StallAfter {
    type Out = Stalling;

    fn connect(
        &self,
        _: &ConnectionDetails,
        chained: Option<Box<dyn Transport>>,
    ) -> Result<Option<Stalling>, ureq::Error> {
        Ok(chained.map(|inner| Stalling {
            inner,
            after: self.0,
        }))
    }
}

#[derive(Debug)]
struct Stalling {
    inner: Box<dyn Transport>,
    after: Duration,
}

impl Stalling {
    /// The sooner of ureq's own deadline and a stall; the inner transports carry it down to the socket's timeout.
    fn cap(&self, timeout: NextTimeout) -> NextTimeout {
        if *timeout.after <= self.after {
            return timeout;
        }
        NextTimeout {
            after: time::Duration::Exact(self.after),
            reason: timeout.reason,
        }
    }
}

impl Transport for Stalling {
    fn buffers(&mut self) -> &mut dyn Buffers {
        self.inner.buffers()
    }

    fn transmit_output(&mut self, amount: usize, timeout: NextTimeout) -> Result<(), ureq::Error> {
        let timeout = self.cap(timeout);
        self.inner.transmit_output(amount, timeout)
    }

    fn await_input(&mut self, timeout: NextTimeout) -> Result<bool, ureq::Error> {
        let timeout = self.cap(timeout);
        self.inner.await_input(timeout)
    }

    fn is_open(&mut self) -> bool {
        self.inner.is_open()
    }

    fn is_tls(&self) -> bool {
        self.inner.is_tls()
    }
}

/// Where the bytes of `into` go until they are whole.
pub fn part_of(into: &Path) -> PathBuf {
    let mut name = into.file_name().unwrap_or_default().to_os_string();
    name.push(".part");
    into.with_file_name(name)
}

/// The file `path` is a download of: itself, or the one its `.part` or `.part.validator` is on the way to.
pub fn whole_of(path: &Path) -> PathBuf {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let whole = name.strip_suffix(".validator").unwrap_or(&name);
    match whole.strip_suffix(".part") {
        Some(whole) => path.with_file_name(whole),
        None => path.to_path_buf(),
    }
}

/// Where the validator (ETag or Last-Modified) of the file a `.part` holds is kept.
fn validator_of(into: &Path) -> PathBuf {
    let mut name = into.file_name().unwrap_or_default().to_os_string();
    name.push(".part.validator");
    into.with_file_name(name)
}

/// How many bytes of `into` are already on disk: the whole file, or its part.
pub fn on_disk(into: &Path) -> u64 {
    std::fs::metadata(into)
        .or_else(|_| std::fs::metadata(part_of(into)))
        .map(|meta| meta.len())
        .unwrap_or(0)
}

/// What a server's `Content-Range: bytes 100-199/500` says the whole file is. `*` (unknown) and anything malformed
/// is None.
pub fn content_range_total(header: &str) -> Option<u64> {
    header
        .trim()
        .strip_prefix("bytes ")?
        .rsplit_once('/')?
        .1
        .trim()
        .parse()
        .ok()
}

/// The first byte a server's `Content-Range: bytes 100-199/500` carries. Anything malformed is None.
fn content_range_start(header: &str) -> Option<u64> {
    header
        .trim()
        .strip_prefix("bytes ")?
        .split_once('-')?
        .0
        .trim()
        .parse()
        .ok()
}

/// How a resumed request has to be asked, from what is on disk: the byte to start at and the validator to send with
/// it. Nothing to resume (no part, or a part of a changeable URL whose validator was lost) is a fresh start at 0.
pub fn resume_from(
    part_len: u64,
    validator: Option<&str>,
    content_addressed: bool,
) -> (u64, Option<String>) {
    if part_len == 0 {
        return (0, None);
    }
    match validator.map(str::trim).filter(|value| !value.is_empty()) {
        Some(validator) => (part_len, Some(validator.to_string())),
        None if content_addressed => (part_len, None),
        None => (0, None),
    }
}

/// Download `url` to `into`, resuming whatever an earlier run left. `headers` ride on the request (a registry's
/// bearer token); `content_addressed` says the URL names one file forever, so a part needs no validator to be resumed.
/// `on_read(have, total)` hears of progress a few times a second and at the end (total 0 when the server did not
/// say), from this thread. A connection that stalls or breaks is asked again, from where it got wherever the server
/// resumes; the error, once that has gone on fruitlessly for a few attempts, says how far it got.
pub fn resumable(
    agent: &ureq::Agent,
    url: &str,
    headers: &[(&str, String)],
    into: &Path,
    content_addressed: bool,
    on_read: &mut dyn FnMut(u64, u64),
) -> Result<(), String> {
    resumable_with(
        agent,
        url,
        headers,
        into,
        content_addressed,
        &PATIENCE,
        on_read,
    )
}

fn resumable_with(
    agent: &ureq::Agent,
    url: &str,
    headers: &[(&str, String)],
    into: &Path,
    content_addressed: bool,
    patience: &Patience,
    on_read: &mut dyn FnMut(u64, u64),
) -> Result<(), String> {
    if into.exists() {
        return Ok(());
    }
    let mut report = Report {
        on_read,
        every: patience.report_every,
        last: None,
    };
    let mut tally = Tally::default();
    let mut tries = 0u32;
    let mut barren = 0u32;
    let mut swaps = patience.slow_swaps;
    // allow(product-polling): the pause between attempts after a download broke, bounded by `Patience`.
    loop {
        tries += 1;
        let ask = Ask {
            url,
            headers,
            into,
            content_addressed,
            swap_if_slow: swaps > 0 && tries + 1 < patience.attempts,
        };
        let why = match attempt(agent, &ask, patience, &mut tally, &mut report) {
            Ok(Outcome::Whole) => return Ok(()),
            Ok(Outcome::Slow) => {
                swaps -= 1;
                barren = 0;
                continue;
            }
            Ok(Outcome::Again) if tries < patience.attempts => continue,
            Ok(Outcome::Again) => "the server refused every range asked of it".to_string(),
            Err(Broke { why, again: false }) => return Err(why),
            Err(Broke { why, again: true }) => why,
        };
        barren = if tally.got > 0 { 0 } else { barren + 1 };
        if barren >= patience.barren || tries >= patience.attempts {
            return Err(gave_up(into, &why, &tally, tries));
        }
        std::thread::sleep(patience.pause * barren.max(1));
    }
}

/// One download's request, the same for every attempt at it.
struct Ask<'a> {
    url: &'a str,
    headers: &'a [(&'a str, String)],
    into: &'a Path,
    content_addressed: bool,
    swap_if_slow: bool,
}

/// What one attempt got to, for the next one and for the error that ends them.
#[derive(Debug, Default)]
struct Tally {
    /// Bytes of the file on disk.
    have: u64,
    /// The whole file, 0 while the server has not said.
    total: u64,
    /// Bytes this attempt added.
    got: u64,
    /// The next attempt picks up at `have`: the server takes ranges, and the part is vouched for.
    resumes: bool,
}

enum Outcome {
    /// The file is whole and in place.
    Whole,
    /// The connection crawled while the server resumes: ask again on a fresh one.
    Slow,
    /// The part on disk could not be resumed and is gone: ask again from the start.
    Again,
}

/// An attempt that ended without the file; `again` when asking once more may go better.
struct Broke {
    why: String,
    again: bool,
}

impl Broke {
    fn retry(why: String) -> Broke {
        Broke { why, again: true }
    }

    fn fatal(why: String) -> Broke {
        Broke { why, again: false }
    }
}

/// `on_read`, told at most every `every` and whenever the caller insists (the start and the end of an attempt).
struct Report<'a> {
    on_read: &'a mut dyn FnMut(u64, u64),
    every: Duration,
    last: Option<Instant>,
}

impl Report<'_> {
    fn now(&mut self, have: u64, total: u64) {
        (self.on_read)(have, total);
        self.last = Some(Instant::now());
    }

    fn soon(&mut self, have: u64, total: u64) {
        if self.last.is_none_or(|at| at.elapsed() >= self.every) {
            self.now(have, total);
        }
    }
}

fn attempt(
    agent: &ureq::Agent,
    ask: &Ask,
    patience: &Patience,
    tally: &mut Tally,
    report: &mut Report,
) -> Result<Outcome, Broke> {
    let into = ask.into;
    let part = part_of(into);
    let validator_file = validator_of(into);
    let part_len = std::fs::metadata(&part).map(|meta| meta.len()).unwrap_or(0);
    let saved = std::fs::read_to_string(&validator_file).ok();
    let (start, if_range) = resume_from(part_len, saved.as_deref(), ask.content_addressed);
    // Until a response says otherwise, how far the download has got is what is on disk.
    tally.got = 0;
    tally.have = part_len;
    if start == 0 {
        tally.resumes = false;
    }
    let forget_part = || {
        let _ = std::fs::remove_file(&part);
        let _ = std::fs::remove_file(&validator_file);
    };

    // The bytes as stored, never compressed on the way: a `Range` counts the bytes the server stores, and so does the
    // length the finished file is checked against.
    let mut request = agent.get(ask.url).header("Accept-Encoding", "identity");
    for (name, value) in ask.headers {
        request = request.header(*name, value.as_str());
    }
    if start > 0 {
        request = request.header("Range", format!("bytes={start}-"));
        if let Some(validator) = &if_range {
            request = request.header("If-Range", validator.as_str());
        }
    }
    let response = match request.call() {
        Ok(response) => response,
        // A part that is already the whole file: the server has no byte after it to send. Start over rather than guess.
        Err(ureq::Error::StatusCode(416)) if start > 0 => {
            forget_part();
            return Ok(Outcome::Again);
        }
        Err(error) => return Err(call_failed(ask.url, &error, patience.stall)),
    };
    let header = |name: &str| {
        response
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .map(str::to_string)
    };
    let length: u64 = header("content-length")
        .and_then(|value| value.parse().ok())
        .unwrap_or(0);
    let resumed = response.status().as_u16() == 206 && start > 0;
    let takes_ranges = resumed
        || header("accept-ranges").is_some_and(|value| value.trim().eq_ignore_ascii_case("bytes"));
    let (mut have, total) = if resumed {
        let range = header("content-range");
        // Glued anywhere but onto the part's end, these bytes would make a file that only the digest could catch.
        if range.as_deref().and_then(content_range_start) != Some(start) {
            forget_part();
            return Err(Broke::retry(format!(
                "{}: the server resumed from somewhere other than byte {start} ({})",
                ask.url,
                range.as_deref().unwrap_or("no Content-Range")
            )));
        }
        let total = range
            .as_deref()
            .and_then(content_range_total)
            .unwrap_or(if length > 0 { start + length } else { 0 });
        (start, total)
    } else {
        // A whole new file: whatever the part held is not a prefix of it. The validator is saved before the first byte,
        // so a run cut short at any point leaves a part a later run can ask about.
        let _ = std::fs::remove_file(&part);
        if let Some(dir) = into.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        match header("etag").or_else(|| header("last-modified")) {
            Some(validator) if !ask.content_addressed => {
                let _ = std::fs::write(&validator_file, validator);
            }
            _ => {
                let _ = std::fs::remove_file(&validator_file);
            }
        }
        (0, length)
    };
    let vouched = ask.content_addressed || validator_file.exists();
    tally.have = have;
    tally.total = total;
    tally.resumes = takes_ranges && vouched;
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&part)
        .map_err(|error| Broke::fatal(format!("could not write {}: {error}", part.display())))?;
    let mut reader = response.into_body().into_reader();
    let mut buffer = vec![0u8; 256 * 1024];
    let swap_if_slow = ask.swap_if_slow && tally.resumes;
    let mut window = (Instant::now(), 0u64);
    report.now(have, total);
    loop {
        let read = match reader.read(&mut buffer) {
            Ok(read) => read,
            Err(error) => {
                report.now(have, total);
                return Err(Broke::retry(read_failed(&error, patience.stall)));
            }
        };
        if read == 0 {
            break;
        }
        file.write_all(&buffer[..read]).map_err(|error| {
            Broke::fatal(format!("could not write {}: {error}", part.display()))
        })?;
        have += read as u64;
        tally.have = have;
        tally.got += read as u64;
        report.soon(have, total);
        window.1 += read as u64;
        let spent = window.0.elapsed();
        if spent >= patience.slow_window {
            let rate = window.1 as f64 / spent.as_secs_f64();
            if swap_if_slow && rate < patience.slow_rate as f64 && (total == 0 || have < total) {
                report.now(have, total);
                return Ok(Outcome::Slow);
            }
            window = (Instant::now(), 0);
        }
    }
    file.flush()
        .map_err(|error| Broke::fatal(format!("could not write {}: {error}", part.display())))?;
    drop(file);
    report.now(have, total);
    if total > 0 && have < total {
        return Err(Broke::retry("the connection closed early".to_string()));
    }
    if total > 0 && have > total {
        // More than the whole file: the part was not a prefix of it after all.
        forget_part();
        tally.have = 0;
        return Err(Broke::retry(format!(
            "{}: the server sent more than the {total} bytes it said the file is",
            ask.url
        )));
    }
    std::fs::rename(&part, into).map_err(|error| {
        Broke::fatal(format!(
            "could not finish writing {}: {error}",
            into.display()
        ))
    })?;
    let _ = std::fs::remove_file(&validator_file);
    Ok(Outcome::Whole)
}

/// A request that brought no response: worth asking again when the network or the server may do better next time.
fn call_failed(url: &str, error: &ureq::Error, stall: Duration) -> Broke {
    let again = match error {
        ureq::Error::StatusCode(code) => matches!(code, 408 | 429 | 500..=599),
        ureq::Error::Io(_)
        | ureq::Error::Timeout(_)
        | ureq::Error::HostNotFound
        | ureq::Error::ConnectionFailed
        | ureq::Error::Protocol(_) => true,
        _ => false,
    };
    let why = match error {
        ureq::Error::Timeout(ureq::Timeout::Connect) => format!("{url}: {error}"),
        ureq::Error::Timeout(_) => format!("{url}: {}", quiet_for(stall)),
        _ => format!("{url}: {error}"),
    };
    Broke { why, again }
}

/// A body that stopped arriving: a stall, or a connection that broke.
fn read_failed(error: &std::io::Error, stall: Duration) -> String {
    let timed_out = error.kind() == std::io::ErrorKind::TimedOut
        || error
            .get_ref()
            .and_then(|inner| inner.downcast_ref::<ureq::Error>())
            .is_some_and(|inner| matches!(inner, ureq::Error::Timeout(_)));
    if timed_out {
        quiet_for(stall)
    } else {
        format!("the connection broke ({error})")
    }
}

fn quiet_for(stall: Duration) -> String {
    if stall >= Duration::from_secs(1) {
        format!("nothing arrived for {} seconds", stall.as_secs())
    } else {
        format!("nothing arrived for {} ms", stall.as_millis())
    }
}

/// The error a download ends with: which file, how far it got, how many times it was asked for, and why the last
/// attempt ended.
fn gave_up(into: &Path, why: &str, tally: &Tally, tries: u32) -> String {
    let name = into
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let have = crate::util::human_bytes(tally.have);
    let reached = if tally.total > 0 {
        format!("{have} of {}", crate::util::human_bytes(tally.total))
    } else {
        have
    };
    let attempts = crate::util::plural(tries as usize, "attempt");
    let next = if tally.resumes && tally.have > 0 {
        "; running it again continues from there"
    } else {
        ""
    };
    format!("the download of {name} stopped at {reached} after {attempts}: {why}{next}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_content_range_names_the_whole_file() {
        assert_eq!(content_range_total("bytes 100-199/500"), Some(500));
        assert_eq!(content_range_total(" bytes 0-0/1 "), Some(1));
        assert_eq!(content_range_total("bytes 100-199/*"), None);
        assert_eq!(content_range_total("items 1-2/3"), None);
        assert_eq!(content_range_total(""), None);
    }

    /* A PART IS ONLY RESUMED WHEN IT CAN BE TRUSTED TO BE A PREFIX OF WHAT THE SERVER SENDS NEXT. */
    #[test]
    fn a_part_is_resumed_only_with_something_that_vouches_for_it() {
        assert_eq!(resume_from(0, Some("\"abc\""), false), (0, None));
        assert_eq!(
            resume_from(500, Some("\"abc\""), false),
            (500, Some("\"abc\"".to_string())),
            "a changeable URL resumes with its validator, so a moved file comes back whole"
        );
        assert_eq!(
            resume_from(500, None, false),
            (0, None),
            "a changeable URL without a validator could glue two versions together: start over"
        );
        assert_eq!(resume_from(500, Some("  "), false), (0, None));
        assert_eq!(
            resume_from(500, None, true),
            (500, None),
            "a blob is checked by its digest, so its part resumes on its own"
        );
    }

    #[test]
    fn the_part_and_its_validator_sit_beside_the_file() {
        let into = Path::new("/tmp/x/Docker Desktop Installer.exe");
        assert_eq!(
            part_of(into),
            PathBuf::from("/tmp/x/Docker Desktop Installer.exe.part")
        );
        assert_eq!(
            validator_of(into),
            PathBuf::from("/tmp/x/Docker Desktop Installer.exe.part.validator")
        );
    }

    use super::test_server::{body_of, serve, Conn};

    /// What a test asks of a download: a quiet connection fails after `stall`, no pause between attempts, and every
    /// reading reported. Swapping a slow connection is left off unless a test turns it on.
    fn patience(stall: Duration) -> Patience {
        Patience {
            stall,
            slow_rate: 0,
            slow_window: Duration::from_secs(3600),
            slow_swaps: 0,
            barren: 3,
            attempts: 20,
            pause: Duration::ZERO,
            report_every: Duration::ZERO,
        }
    }

    fn fetch(
        url: &str,
        into: &Path,
        content_addressed: bool,
        patience: &Patience,
    ) -> (Result<(), String>, Vec<(u64, u64)>) {
        let mut readings = Vec::new();
        let result = resumable_with(
            &agent_stalling_after(patience.stall),
            url,
            &[],
            into,
            content_addressed,
            patience,
            &mut |have, total| readings.push((have, total)),
        );
        (result, readings)
    }

    /* The bug jurek hit (2026-12-09): a body that takes longer than ANY timeout the agent has, arriving all along. With
    the old agent's whole-body budget scaled down to the same 300 ms, this died a third of the way in. */
    #[test]
    fn a_slow_body_that_keeps_moving_is_not_cut_off() {
        let body = body_of(64_000);
        let served = body.clone();
        let server = serve(move |conn: &mut Conn| {
            conn.head("200 OK", served.len(), "");
            conn.trickle(&served, 4_000, Duration::from_millis(60));
        });
        let dir = tempfile::tempdir().unwrap();
        let into = dir.path().join("buildx.exe");
        let started = Instant::now();
        let (result, readings) = fetch(
            &server.url("buildx.exe"),
            &into,
            true,
            &patience(Duration::from_millis(300)),
        );
        result.unwrap();
        assert!(
            started.elapsed() > Duration::from_millis(800),
            "the body took longer than the stall timeout: {:?}",
            started.elapsed()
        );
        assert_eq!(std::fs::read(&into).unwrap(), body);
        assert_eq!(server.requests().len(), 1, "one connection, never cut");
        assert_eq!(readings.last(), Some(&(64_000, 64_000)));
        assert!(!part_of(&into).exists());
    }

    /* A connection that goes quiet mid-body is dropped after the stall, not when the server gives up on it, and the
    next one carries on from the byte it reached. */
    #[test]
    fn a_stalled_connection_is_dropped_and_the_next_one_resumes_where_it_stopped() {
        let body = body_of(100_000);
        let served = body.clone();
        let server = serve(move |conn: &mut Conn| match conn.range {
            None => {
                conn.head("200 OK", served.len(), "Accept-Ranges: bytes\r\n");
                conn.send(&served[..30_000]);
                conn.hang(Duration::from_secs(5));
            }
            Some(from) => {
                conn.partial(from, served.len());
                conn.send(&served[from..]);
            }
        });
        let dir = tempfile::tempdir().unwrap();
        let into = dir.path().join("engine.tar.gz");
        let started = Instant::now();
        let (result, _) = fetch(
            &server.url("engine.tar.gz"),
            &into,
            true,
            &patience(Duration::from_millis(300)),
        );
        result.unwrap();
        assert!(
            started.elapsed() < Duration::from_secs(3),
            "the stall was noticed by the client, not waited out: {:?}",
            started.elapsed()
        );
        assert_eq!(std::fs::read(&into).unwrap(), body);
        let requests = server.requests();
        assert_eq!(requests.len(), 2);
        assert!(!requests[0].contains("range:"), "{}", requests[0]);
        assert!(
            requests[1].contains("range: bytes=30000-"),
            "{}",
            requests[1]
        );
    }

    /* Bounded: a server that never sends another byte ends the download after `barren` attempts in a row, with how far
    it got, and the part stays for a later run to resume. */
    #[test]
    fn a_download_that_stops_moving_fails_saying_how_far_it_got() {
        let body = body_of(100_000);
        let served = body.clone();
        let server = serve(move |conn: &mut Conn| {
            match conn.range {
                None => {
                    conn.head("200 OK", served.len(), "Accept-Ranges: bytes\r\n");
                    conn.send(&served[..10_000]);
                }
                Some(from) => conn.partial(from, served.len()),
            }
            conn.hang(Duration::from_secs(5));
        });
        let dir = tempfile::tempdir().unwrap();
        let into = dir.path().join("buildx.exe");
        let (result, _) = fetch(
            &server.url("buildx.exe"),
            &into,
            true,
            &patience(Duration::from_millis(200)),
        );
        let error = result.unwrap_err();
        assert_eq!(
            error,
            "the download of buildx.exe stopped at 10.0 KB of 100.0 KB after 4 attempts: nothing arrived for 200 ms; \
             running it again continues from there"
        );
        assert_eq!(
            server.requests().len(),
            4,
            "the first attempt moved bytes; three more brought none"
        );
        assert_eq!(std::fs::read(part_of(&into)).unwrap(), body[..10_000]);
        assert!(!into.exists());
    }

    /* A server that ignores Range sends the whole file again: the part is replaced, never glued onto. */
    #[test]
    fn a_server_that_refuses_range_gets_the_file_started_over() {
        let body = body_of(50_000);
        let served = body.clone();
        let server = serve(move |conn: &mut Conn| {
            conn.head("200 OK", served.len(), "");
            conn.send(&served);
        });
        let dir = tempfile::tempdir().unwrap();
        let into = dir.path().join("cli.zip");
        std::fs::write(part_of(&into), vec![0xEEu8; 20_000]).unwrap();
        let (result, readings) = fetch(
            &server.url("cli.zip"),
            &into,
            true,
            &patience(Duration::from_secs(5)),
        );
        result.unwrap();
        assert_eq!(std::fs::read(&into).unwrap(), body);
        assert!(server.requests()[0].contains("range: bytes=20000-"));
        assert_eq!(
            readings.first(),
            Some(&(0, 50_000)),
            "progress starts over too"
        );
    }

    /* jurek's connection to GitHub's CDN crawled at 40 KB/s where a fresh one ran at megabytes a second: where the
    server resumes, a crawl is swapped for a fresh connection, carrying on from the byte it reached. */
    #[test]
    fn a_crawling_connection_is_swapped_for_a_fresh_one_where_the_server_resumes() {
        let body = body_of(200_000);
        let served = body.clone();
        let server = serve(move |conn: &mut Conn| match conn.range {
            None => {
                conn.head("200 OK", served.len(), "Accept-Ranges: bytes\r\n");
                conn.trickle(&served, 1_000, Duration::from_millis(20));
            }
            Some(from) => {
                conn.partial(from, served.len());
                conn.send(&served[from..]);
            }
        });
        let dir = tempfile::tempdir().unwrap();
        let into = dir.path().join("installer.exe");
        let started = Instant::now();
        let crawl = Patience {
            slow_rate: 500_000,
            slow_window: Duration::from_millis(300),
            slow_swaps: 3,
            ..patience(Duration::from_secs(5))
        };
        let (result, _) = fetch(&server.url("installer.exe"), &into, true, &crawl);
        result.unwrap();
        assert_eq!(std::fs::read(&into).unwrap(), body);
        let requests = server.requests();
        assert_eq!(requests.len(), 2, "{requests:?}");
        assert!(requests[1].contains("range: bytes="), "{}", requests[1]);
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "the crawl would have taken 4 s: {:?}",
            started.elapsed()
        );
    }

    /* Where the server would not resume, a swap would start the file over: a crawl there is kept to the end. */
    #[test]
    fn a_crawl_is_kept_where_the_server_would_not_resume() {
        let body = body_of(20_000);
        let served = body.clone();
        let server = serve(move |conn: &mut Conn| {
            conn.head("200 OK", served.len(), "");
            conn.trickle(&served, 1_000, Duration::from_millis(30));
        });
        let dir = tempfile::tempdir().unwrap();
        let into = dir.path().join("file.bin");
        let crawl = Patience {
            slow_rate: 500_000,
            slow_window: Duration::from_millis(100),
            slow_swaps: 3,
            ..patience(Duration::from_secs(5))
        };
        let (result, _) = fetch(&server.url("file.bin"), &into, true, &crawl);
        result.unwrap();
        assert_eq!(std::fs::read(&into).unwrap(), body);
        assert_eq!(server.requests().len(), 1);
    }

    /* The real thing, against a local server that honours Range — the case a restart halfway through produces. */
    #[test]
    fn a_download_cut_short_is_finished_from_where_it_stopped() {
        let body = body_of(200_000);
        let served = body.clone();
        let server = serve(move |conn: &mut Conn| match conn.range {
            Some(from) => {
                conn.partial_with(from, served.len(), "ETag: \"v1\"\r\n");
                conn.send(&served[from..]);
            }
            None => {
                conn.head("200 OK", served.len(), "ETag: \"v1\"\r\n");
                conn.send(&served);
            }
        });
        let dir = tempfile::tempdir().unwrap();
        let into = dir.path().join("installer.exe");
        // What a run that died at 70 000 bytes left behind.
        std::fs::write(part_of(&into), &body[..70_000]).unwrap();
        std::fs::write(validator_of(&into), "\"v1\"").unwrap();
        let mut last = (0, 0);
        resumable(
            &agent(),
            &server.url("installer.exe"),
            &[],
            &into,
            false,
            &mut |have, total| last = (have, total),
        )
        .unwrap();
        assert_eq!(
            std::fs::read(&into).unwrap(),
            body,
            "the file is whole and in order"
        );
        assert_eq!(
            last,
            (200_000, 200_000),
            "progress counts the part it already had"
        );
        assert!(!part_of(&into).exists() && !validator_of(&into).exists());
        let request = server.requests()[0].clone();
        assert!(request.contains("range: bytes=70000-"), "{request}");
        assert!(request.contains("if-range: \"v1\""), "{request}");
        assert!(request.contains("accept-encoding: identity"), "{request}");
    }

    #[test]
    fn a_content_range_names_its_first_byte() {
        assert_eq!(content_range_start("bytes 100-199/500"), Some(100));
        assert_eq!(content_range_start(" bytes 0-0/1 "), Some(0));
        assert_eq!(content_range_start("bytes */500"), None);
        assert_eq!(content_range_start(""), None);
    }
}

/// A local HTTP server for the download tests here and in the engine's fetch: each connection on a thread of its own
/// (so a stalled one holds up nothing), handed to a closure that answers it however the test needs.
#[cfg(test)]
pub(crate) mod test_server {
    use std::io::{Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    /// A body whose every byte says where it is, so a misplaced one shows.
    pub fn body_of(len: u32) -> Vec<u8> {
        (0..len).map(|i| (i % 251) as u8).collect()
    }

    pub struct Server {
        port: u16,
        requests: Arc<Mutex<Vec<String>>>,
    }

    impl Server {
        pub fn url(&self, name: &str) -> String {
            format!("http://127.0.0.1:{}{OURS}{name}", self.port)
        }

        /// Every request's head so far, lowercased, in the order they came.
        pub fn requests(&self) -> Vec<String> {
            self.requests.lock().unwrap().clone()
        }
    }

    /// One connection: the byte its `Range: bytes=N-` asked to start at, and ways to answer.
    pub struct Conn {
        pub range: Option<usize>,
        stream: TcpStream,
    }

    impl Conn {
        pub fn head(&mut self, status: &str, length: usize, extra: &str) {
            let head = format!(
                "HTTP/1.1 {status}\r\nContent-Length: {length}\r\n{extra}Connection: close\r\n\r\n"
            );
            let _ = self.stream.write_all(head.as_bytes());
        }

        /// A 206 for the rest of a file of `whole` bytes from `from`.
        pub fn partial(&mut self, from: usize, whole: usize) {
            self.partial_with(from, whole, "");
        }

        pub fn partial_with(&mut self, from: usize, whole: usize, extra: &str) {
            let range = format!(
                "Content-Range: bytes {from}-{}/{whole}\r\n{extra}",
                whole - 1
            );
            self.head("206 Partial Content", whole - from, &range);
        }

        pub fn send(&mut self, bytes: &[u8]) {
            let _ = self.stream.write_all(bytes);
            let _ = self.stream.flush();
        }

        /// The bytes `piece` at a time, `every` apart: a connection that is slow but moving.
        pub fn trickle(&mut self, bytes: &[u8], piece: usize, every: Duration) {
            for chunk in bytes.chunks(piece) {
                if self.stream.write_all(chunk).is_err() {
                    return;
                }
                let _ = self.stream.flush();
                std::thread::sleep(every);
            }
        }

        /// Hold the connection open and send nothing: a stall.
        pub fn hang(&mut self, for_: Duration) {
            std::thread::sleep(for_);
        }
    }

    /// Where every test file is served. Anything else is a stranger: this sandbox probes each port that starts
    /// listening (`GET /`), and a probe counted as an attempt fails the tests that count them.
    const OURS: &str = "/download-test/";

    pub fn serve(answer: impl Fn(&mut Conn) + Send + Sync + 'static) -> Server {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let requests = Arc::new(Mutex::new(Vec::<String>::new()));
        let seen = requests.clone();
        let answer = Arc::new(answer);
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let head = read_head(&mut stream).to_ascii_lowercase();
                if !head.starts_with(&format!("get {OURS}")) {
                    let _ = stream.write_all(
                        b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                    );
                    continue;
                }
                let range = head
                    .lines()
                    .find_map(|line| line.strip_prefix("range: bytes="))
                    .and_then(|range| range.trim().trim_end_matches('-').parse::<usize>().ok());
                seen.lock().unwrap().push(head);
                let answer = answer.clone();
                std::thread::spawn(move || answer(&mut Conn { range, stream }));
            }
        });
        Server { port, requests }
    }

    fn read_head(stream: &mut TcpStream) -> String {
        let mut head = Vec::new();
        let mut byte = [0u8; 1];
        while !head.ends_with(b"\r\n\r\n") {
            match stream.read(&mut byte) {
                Ok(1) => head.push(byte[0]),
                _ => break,
            }
        }
        String::from_utf8_lossy(&head).into_owned()
    }
}
