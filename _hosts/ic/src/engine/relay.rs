//! Optional message-mode pipe speeds Windows Docker I/O: one per distro/account, remote clients denied, only that account and SYSTEM allowed.
//! Forward to the TLS endpoint with the account certificate only after client data; zero-length messages represent half-close.
//! Run hashed ic copies so upgrades cannot replace a live relay; relay/current selects the serving copy and old copies drain connections.
//! A newer copy joins the pipe beside the older one, which listens until the newer names itself in relay/serving.
//! Stop/hold/remove clear relay/current. Clients use engine.json's pipe while a relay listens on it and fall back to TLS otherwise.

use std::ffi::c_void;
use std::io::{self, BufRead, Read, Write};
use std::net::{IpAddr, Ipv4Addr, Shutdown, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use intentic_docker_host::engine_pipe;
use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, PrivateKeyDer, ServerName};
use rustls::{ClientConfig, ClientConnection, RootCertStore};

use super::paths;
use super::record::EngineRecord;

/// How often a relay looks whether it is still the one named in `relay/current`, where its folder cannot be watched for
/// the change (see [`Watch`]); a watched folder wakes it the moment the file changes, and nothing else does.
const LOOK_EVERY_MS: u32 = 5_000;
/// How long `ic engine start` waits for a relay it started to say it holds the pipe.
const READY_WAIT: Duration = Duration::from_secs(10);
/// How long a relay tries to claim the pipe, or to join the one this account already holds, before it gives up.
const HANDOVER: Duration = Duration::from_secs(20);
/// How many failed waits for a client in a row a relay takes, each on a fresh instance, before it gives the pipe up.
const ACCEPT_TRIES: u32 = 3;
/// How long a relay that has been replaced waits for its own connections before it ends anyway.
const DRAIN: Duration = Duration::from_secs(600);
/// Each direction's buffer, and the pipe's own buffers (advisory to Windows).
const CHUNK: usize = 256 * 1024;
const PIPE_BUFFER: u32 = 1 << 20;

/* ------------------------------------------------------------------------------------------------------------------ */
/* Where the relay lives, and who serves.                                                                             */
/* ------------------------------------------------------------------------------------------------------------------ */

fn relay_dir() -> Option<PathBuf> {
    paths::home().map(|home| home.join(".intentic").join("engine").join("relay"))
}

fn current_path() -> Option<PathBuf> {
    relay_dir().map(|dir| dir.join("current"))
}

/// The copy of ic named as the one that serves, if any.
fn current() -> Option<String> {
    named().filter(|name| !name.is_empty())
}

/// `relay/current` as it reads now: empty after a stop, None while it cannot be read at all (a replacement that is not
/// one rename, an antivirus holding it), which says nothing about who serves.
fn named() -> Option<String> {
    let text = std::fs::read_to_string(current_path()?).ok()?;
    Some(text.trim().to_string())
}

fn set_current(name: &str) -> Result<(), String> {
    let path = current_path().ok_or("could not find this account's home folder.")?;
    if let Some(dir) = path.parent() {
        paths::ensure_dir(dir)?;
    }
    write_name(&path, name).map_err(|error| format!("{}: {error}", path.display()))
}

/// `relay/serving`: the copy that last said it holds the pipe. Written by the relay itself once it does, which is what
/// the relay it replaces waits for before it stops listening (see [`run`]).
fn serving_path() -> Option<PathBuf> {
    relay_dir().map(|dir| dir.join("serving"))
}

fn serving() -> Option<String> {
    let text = std::fs::read_to_string(serving_path()?).ok()?;
    let name = text.trim();
    (!name.is_empty()).then(|| name.to_string())
}

fn set_serving(name: &str) -> Result<(), String> {
    let path = serving_path().ok_or("could not find this account's home folder.")?;
    write_name(&path, name).map_err(|error| format!("{}: {error}", path.display()))
}

/// `relay/current` or `relay/serving` replaced by a rename rather than written in place: a rename is a change of name in
/// the folder, which a relay's watch hears at once, where Windows may hold back a write-time change until its cache is
/// flushed. A rename Windows refuses falls back to the write in place, which the watch hears too, if later.
fn write_name(path: &Path, name: &str) -> io::Result<()> {
    let staged = path.with_extension("new");
    std::fs::write(&staged, name)?;
    std::fs::rename(&staged, path).or_else(|_| {
        let _ = std::fs::remove_file(&staged);
        std::fs::write(path, name)
    })
}

/// The pipe's last path segment for this account's engine.
pub fn leaf(distro: &str) -> String {
    let user = std::env::var("USERNAME").unwrap_or_else(|_| "user".to_string());
    engine_pipe::leaf(distro, &user)
}

/// The relay's log, beside every other log of ic's (~/.intentic/logs) rather than in the relay folder, which the
/// engine's removal deletes: a relay that misbehaved during a move is read after the engine has gone.
fn log_path() -> PathBuf {
    crate::logfile::log_dir().join("pipe-relay.log")
}

fn log(line: &str) {
    crate::logfile::append_rotating(&log_path(), line, 1 << 20);
}

/* ------------------------------------------------------------------------------------------------------------------ */
/* Keeping one running: `ic engine start` and `stop`.                                                                 */
/* ------------------------------------------------------------------------------------------------------------------ */

/// A relay of this ic serving `record`'s engine, and the record naming its pipe. Started from a copy of this binary
/// (copied once per build), handed over to when an older copy serves, left alone when this copy already does.
pub fn ensure(record: &mut EngineRecord) -> Result<(), String> {
    let dir = relay_dir().ok_or("could not find this account's home folder.")?;
    paths::ensure_dir(&dir)?;
    let copy = private_copy(&dir)?;
    let name = copy
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let leaf = leaf(&record.distro);
    let path = format!(r"\\.\pipe\{leaf}");
    let named = current();
    // Written only to change it: every relay wakes for each write.
    if named.as_deref() != Some(name.as_str()) {
        set_current(&name)?;
    }
    // Left alone only when this copy is the one named, said it serves, and a relay listens on the pipe: a pipe that is
    // merely there may be an older relay's connections draining with nobody listening (2026-12-15).
    let served = named.as_deref() == Some(name.as_str())
        && serving().as_deref() == Some(name.as_str())
        && engine_pipe::present(&path);
    if !served {
        let said = spawn(&copy)?;
        if !wait_ready(said, READY_WAIT) {
            return Err(format!(
                "the relay did not open {path} (see {})",
                log_path().display()
            ));
        }
    }
    let host = engine_pipe::host_for(&leaf);
    if record.pipe.as_deref() != Some(host.as_str()) {
        record.pipe = Some(host);
        record.save()?;
    }
    // Copies no relay runs from any more; one still running refuses to go, and goes on a later start.
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let file = entry.file_name().to_string_lossy().into_owned();
            if file.starts_with("ic-") && file.ends_with(".exe") && file != name {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
    Ok(())
}

/// Every relay of this account stops taking connections, and ends once its own are done.
pub fn stop() {
    if let Some(path) = current_path() {
        if path.exists() {
            let _ = write_name(&path, "");
        }
    }
}

/// The relay folder, once nothing runs from it any more (the removal of the engine).
pub fn remove_files() {
    stop();
    if let Some(dir) = relay_dir() {
        let deadline = Instant::now() + Duration::from_secs(8);
        // allow(product-polling): Windows keeps a running relay's copy of ic from being deleted, and nothing here holds a handle on that process to wait for; tried again for a few seconds while the stopped relays end.
        while std::fs::remove_dir_all(&dir).is_err() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(500));
        }
    }
}

/// This binary, copied to `ic-<first 12 hex of its SHA-256>.exe` in `dir` unless that copy is there already.
fn private_copy(dir: &Path) -> Result<PathBuf, String> {
    use sha2::{Digest, Sha256};
    let exe =
        std::env::current_exe().map_err(|error| format!("could not find ic itself: {error}"))?;
    let bytes = std::fs::read(&exe).map_err(|error| format!("{}: {error}", exe.display()))?;
    let digest = Sha256::digest(&bytes);
    let hash: String = digest
        .iter()
        .take(6)
        .map(|byte| format!("{byte:02x}"))
        .collect();
    let copy = dir.join(format!("ic-{hash}.exe"));
    if !copy.is_file() {
        let staged = dir.join(format!("ic-{hash}.exe.new"));
        std::fs::write(&staged, &bytes)
            .map_err(|error| format!("{}: {error}", staged.display()))?;
        std::fs::rename(&staged, &copy).map_err(|error| format!("{}: {error}", copy.display()))?;
    }
    Ok(copy)
}

/// Wait, at most `limit`, for the relay just started to say `serving` (it holds the pipe) or to end without it (it could
/// not): its stdout is a pipe to this run, so either is heard as it happens. True when it said `serving`.
fn wait_ready(said: std::process::ChildStdout, limit: Duration) -> bool {
    let (heard, hear) = std::sync::mpsc::channel::<bool>();
    std::thread::spawn(move || {
        let mut line = String::new();
        let _ = io::BufReader::new(said).read_line(&mut line);
        let _ = heard.send(line.trim() == "serving");
    });
    hear.recv_timeout(limit).unwrap_or(false)
}

/// The relay started from `copy`, detached; its stdout comes back to this run, which reads its `serving` line.
fn spawn(copy: &Path) -> Result<std::process::ChildStdout, String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const DETACHED_PROCESS: u32 = 0x0000_0008;
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
    super::windows::keep_own_handles();
    Command::new(copy)
        .args(["engine", "relay"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW | DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP)
        .spawn()
        .map_err(|error| format!("could not start the relay: {error}"))?
        .stdout
        .take()
        .ok_or_else(|| "could not start the relay: no pipe to hear it on".to_string())
}

/* ------------------------------------------------------------------------------------------------------------------ */
/* `ic engine relay`: the server.                                                                                     */
/* ------------------------------------------------------------------------------------------------------------------ */

pub fn run() -> Result<(), String> {
    let record =
        EngineRecord::load().ok_or("the intentic engine is not installed on this device.")?;
    let port = super::windows::port_from_host(&record.host);
    let config = tls_config(Path::new(&record.cert_path))?;
    let me = std::env::current_exe()
        .ok()
        .and_then(|exe| {
            exe.file_name()
                .map(|name| name.to_string_lossy().into_owned())
        })
        .unwrap_or_default();
    let still_mine = || current().as_deref() == Some(me.as_str());
    let replaced = || replaced(&me, named().as_deref(), serving().as_deref());
    let path = format!(r"\\.\pipe\{}", leaf(&record.distro));
    let wide: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
    let security = Security::this_account().map_err(|error| format!("pipe security: {error}"))?;
    // Made before anything reads `relay/current`, so no change after that read goes unheard.
    let watch = relay_dir().and_then(|dir| Watch::on(&dir));

    let claimed = claim(&wide, &security, &still_mine).map_err(|error| {
        log(&format!("{me}: could not claim {path}: {error}"));
        format!("could not claim {path}: {error}")
    })?;
    // What the relay this one replaces waits for before it stops listening.
    if let Err(problem) = set_serving(&me) {
        log(&format!(
            "{me}: could not say it serves ({problem}); the relay before it keeps listening too"
        ));
    }
    log(&format!("{me}: serving {path} for 127.0.0.1:{port}"));
    // What `ic engine start` waits for (wait_ready): the pipe is ours. Nobody may be reading any more.
    let _ = writeln!(io::stdout(), "serving").and_then(|()| io::stdout().flush());
    let active = Arc::new(Active::default());
    let event = Event::new().map_err(|error| error.to_string())?;
    let mut listening = Some(claimed);
    let mut failures = 0u32;
    while let Some(pipe) = listening.take() {
        match pipe.accept(&event, watch.as_ref(), &replaced) {
            Ok(true) => {
                failures = 0;
                // The next client's instance before this one is served. Without one, this client is still served and
                // the relay ends after it: clients reach the TLS endpoint meanwhile, and the next start brings one back.
                listening = create_instance(&wide, false, &security)
                    .map_err(|error| {
                        log(&format!("{me}: could not open another instance: {error}"));
                    })
                    .ok();
                let config = config.clone();
                let active = active.clone();
                active.change(1);
                std::thread::spawn(move || {
                    serve(pipe, &config, port);
                    active.change(-1);
                });
            }
            Ok(false) => {}
            // One instance failing is not the pipe failing: this relay listens again on a fresh one, and gives the pipe
            // up only when failures keep coming (before 2026-12-15 the first one ended it, while it was still the relay).
            Err(error) => {
                failures += 1;
                log(&format!("{me}: waiting for a client failed: {error}"));
                drop(pipe);
                if failures < ACCEPT_TRIES {
                    listening = create_instance(&wide, false, &security)
                        .map_err(|error| {
                            log(&format!("{me}: could not open another instance: {error}"));
                        })
                        .ok();
                }
            }
        }
    }
    log(&format!(
        "{me}: no longer the relay; ending once its connections are done"
    ));
    active.until_none(DRAIN);
    Ok(())
}

/// The pipe's name for this relay: its first instance, which nobody else can have made then; or, while another relay of
/// this account holds the name (an older one listening until this one serves, or draining connections for up to DRAIN
/// once it stopped), one more instance of that same pipe, kept only when the pipe is this account's ([`join`]). Tried
/// until HANDOVER has passed, or `wanted` says a newer start or a stop came meanwhile.
fn claim(name: &[u16], security: &Security, wanted: &dyn Fn() -> bool) -> io::Result<Pipe> {
    const ERROR_ACCESS_DENIED: i32 = 5;
    let deadline = Instant::now() + HANDOVER;
    // allow(product-polling): a name held by somebody else's pipe frees only when its last handle closes, and Windows offers no wait on that; bounded by HANDOVER.
    loop {
        let error = match create_instance(name, true, security) {
            Ok(pipe) => return Ok(pipe),
            // Refused as the first instance: the name is taken.
            Err(error) if error.raw_os_error() == Some(ERROR_ACCESS_DENIED) => {
                match join(name, security) {
                    Ok(pipe) => return Ok(pipe),
                    Err(error) => error,
                }
            }
            Err(error) => error,
        };
        if Instant::now() >= deadline || !wanted() {
            return Err(error);
        }
        std::thread::sleep(Duration::from_millis(250));
    }
}

/// One more instance of the pipe that holds the name, when that pipe is this account's: owned by it (or by SYSTEM or
/// the Administrators, who could take it anyway). Every instance of a name shares the first one's security, so a pipe
/// another account made, and let this one into, is left at once rather than served.
fn join(name: &[u16], security: &Security) -> io::Result<Pipe> {
    const SYSTEM: &str = "S-1-5-18";
    const ADMINISTRATORS: &str = "S-1-5-32-544";
    let pipe = create_instance(name, false, security)?;
    let owner = pipe.owner()?;
    if owner == security.sid || owner == SYSTEM || owner == ADMINISTRATORS {
        return Ok(pipe);
    }
    Err(io::Error::new(
        io::ErrorKind::PermissionDenied,
        format!("the pipe is held by another account ({owner})"),
    ))
}

/// Whether the relay `me` stops listening, given `relay/current` (None while it cannot be read) and `relay/serving`:
/// at once for a stop (an empty `relay/current`), and for a newer start only once the relay it started says it holds
/// the pipe, so the pipe always has a relay listening; one that never manages to leaves `me` serving, and so does a
/// `relay/current` it cannot read. Before 2026-12-15 a relay stopped listening the moment `relay/current` named
/// another (or could not be read), the newer one could not take the name while the older one's connections (a `docker
/// events` that never ends) drained, gave up after HANDOVER, and the pipe went unserved for the whole DRAIN. Pure.
fn replaced(me: &str, current: Option<&str>, serving: Option<&str>) -> bool {
    match current {
        None => false,
        Some("") => true,
        Some(name) if name == me => false,
        Some(name) => serving == Some(name),
    }
}

/// How many clients this relay is serving, and a wake for the moment the last one is done.
#[derive(Default)]
struct Active {
    count: Mutex<usize>,
    none: Condvar,
}

impl Active {
    fn change(&self, by: isize) {
        let mut count = self
            .count
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        *count = count.saturating_add_signed(by);
        if *count == 0 {
            self.none.notify_all();
        }
    }

    /// Until no client is left, or `limit` has passed.
    fn until_none(&self, limit: Duration) {
        let count = self
            .count
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let _ = self
            .none
            .wait_timeout_while(count, limit, |count| *count > 0);
    }
}

fn tls_config(certs: &Path) -> Result<Arc<ClientConfig>, String> {
    let read = |name: &str| certs.join(name);
    let mut roots = RootCertStore::empty();
    for cert in
        CertificateDer::pem_file_iter(read("ca.pem")).map_err(|error| format!("ca.pem: {error}"))?
    {
        let cert = cert.map_err(|error| format!("ca.pem: {error}"))?;
        roots
            .add(cert)
            .map_err(|error| format!("ca.pem: {error}"))?;
    }
    let chain: Vec<CertificateDer<'static>> = CertificateDer::pem_file_iter(read("cert.pem"))
        .map_err(|error| format!("cert.pem: {error}"))?
        .collect::<Result<_, _>>()
        .map_err(|error| format!("cert.pem: {error}"))?;
    let key = PrivateKeyDer::from_pem_file(read("key.pem"))
        .map_err(|error| format!("key.pem: {error}"))?;
    let config = ClientConfig::builder_with_provider(Arc::new(
        rustls::crypto::aws_lc_rs::default_provider(),
    ))
    .with_safe_default_protocol_versions()
    .map_err(|error| error.to_string())?
    .with_root_certificates(roots)
    .with_client_auth_cert(chain, key)
    .map_err(|error| format!("the client certificate: {error}"))?;
    Ok(Arc::new(config))
}

/// One client, carried to the engine until either side ends. Three threads, so no direction waits on another: the
/// client's bytes go up from one, the engine's are read and decrypted on a second, and this one writes them to the
/// pipe (measured on omen: one thread taking turns used under half a core and moved 125–170 MB/s).
fn serve(pipe: Pipe, config: &Arc<ClientConfig>, port: u16) {
    let (Ok(up_event), Ok(down_event)) = (Event::new(), Event::new()) else {
        pipe.finish();
        return;
    };
    let mut buffer = vec![0u8; CHUNK];
    // Nothing is opened to the engine for a client that never speaks (a probe of whether the pipe is there).
    let first = match pipe.read(&up_event, &mut buffer) {
        Ok(Got::Bytes(read)) => read,
        _ => {
            pipe.finish();
            return;
        }
    };
    let (tls, mut from_engine) = match Tls::open(config, port) {
        Ok(opened) => opened,
        Err(error) => {
            log(&format!(
                "could not reach the engine at 127.0.0.1:{port}: {error}"
            ));
            pipe.finish();
            return;
        }
    };
    if tls.send(&buffer[..first]).is_err() {
        tls.shutdown();
        pipe.finish();
        return;
    }
    let pipe = Arc::new(pipe);
    // Dropped by the client's thread as it ends, which is how the end of the connection below hears it.
    let (up_alive, up_ended) = std::sync::mpsc::channel::<()>();
    let up = {
        let pipe = pipe.clone();
        let tls = tls.clone();
        std::thread::spawn(move || {
            let _alive = up_alive;
            loop {
                match pipe.read(&up_event, &mut buffer) {
                    Ok(Got::Bytes(read)) => {
                        if tls.send(&buffer[..read]).is_err() {
                            tls.shutdown();
                            break;
                        }
                    }
                    // The client is done sending (stdin's end in `docker run -i`): the engine hears the same.
                    Ok(Got::EndOfMessages) => {
                        let _ = tls.close_write();
                        break;
                    }
                    Ok(Got::Closed) | Err(_) => {
                        tls.shutdown();
                        break;
                    }
                }
            }
        })
    };
    let (plain_out, plain_in) = std::sync::mpsc::sync_channel::<Vec<u8>>(8);
    let down = {
        let tls = tls.clone();
        std::thread::spawn(move || {
            let mut wire = vec![0u8; CHUNK];
            loop {
                let read = match from_engine.read(&mut wire) {
                    Ok(0) | Err(_) => break,
                    Ok(read) => read,
                };
                let mut plain = Vec::with_capacity(read);
                let open = match tls.receive(&wire[..read], &mut plain) {
                    Ok(open) => open,
                    Err(_) => break,
                };
                if !plain.is_empty() && plain_out.send(plain).is_err() {
                    break;
                }
                if !open {
                    break;
                }
            }
        })
    };
    for plain in plain_in.iter() {
        if !pipe.write_all(&down_event, &plain).unwrap_or(false) {
            break;
        }
    }
    // Gone before the engine's thread is waited for, which may be waiting to hand over more.
    drop(plain_in);
    // The engine is done (or the client is gone): the client hears the end (a zero-length message) and reads what is
    // left; the client's direction is ended (a read of the pipe it may be waiting in is cancelled until it has gone);
    // and the pipe closes when the last of `pipe` is dropped, below, which is the end a client that missed the
    // zero-length message still reads as one (Pipe::finish).
    let _ = pipe.write_all(&down_event, &[]);
    pipe.finish();
    tls.shutdown();
    // allow(product-polling): CancelIoEx ends only a read already pending; one the client's thread posts just after it is ended by the next cancel. The thread's end wakes this at once.
    loop {
        pipe.cancel();
        match up_ended.recv_timeout(Duration::from_millis(20)) {
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => continue,
            _ => break,
        }
    }
    let _ = up.join();
    let _ = down.join();
}

/// How many encrypted bytes may wait for the engine's socket before the client's direction stops reading the pipe.
const QUEUE_LIMIT: usize = 8 << 20;

/// One TLS session to the engine. Every record is made, and handed to the one thread that writes the socket, under the
/// session's lock, so records reach the engine in the order they were numbered whichever direction made them (the
/// client's data, or a reply the engine's own records call for), and no lock is held while a socket blocks.
struct Tls {
    connection: Mutex<ClientConnection>,
    to_socket: Mutex<std::sync::mpsc::Sender<Vec<u8>>>,
    queued: Arc<Queued>,
    control: TcpStream,
}

/// The encrypted bytes waiting for the engine's socket, and a wake for the client's direction when they fall back under
/// QUEUE_LIMIT, or the socket's writer ends and they never will.
#[derive(Default)]
struct Queued {
    state: Mutex<(usize, bool)>,
    room: Condvar,
}

impl Queued {
    fn lock(&self) -> std::sync::MutexGuard<'_, (usize, bool)> {
        self.state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn add(&self, bytes: usize) {
        self.lock().0 += bytes;
    }

    fn sent(&self, bytes: usize) {
        let mut state = self.lock();
        state.0 = state.0.saturating_sub(bytes);
        if state.0 <= QUEUE_LIMIT {
            self.room.notify_all();
        }
    }

    /// The socket's writer has ended: nothing waits for room again.
    fn close(&self) {
        self.lock().1 = true;
        self.room.notify_all();
    }

    /// Until the queue is under QUEUE_LIMIT; Err once the socket's writer has ended.
    fn wait_for_room(&self) -> io::Result<()> {
        let state = self
            .room
            .wait_while(self.lock(), |(bytes, closed)| {
                *bytes > QUEUE_LIMIT && !*closed
            })
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if state.1 {
            return Err(io::Error::from(io::ErrorKind::BrokenPipe));
        }
        Ok(())
    }
}

impl Tls {
    fn open(config: &Arc<ClientConfig>, port: u16) -> io::Result<(Arc<Tls>, TcpStream)> {
        let mut socket = TcpStream::connect((Ipv4Addr::LOCALHOST, port))?;
        socket.set_nodelay(true)?;
        let name = ServerName::IpAddress(IpAddr::V4(Ipv4Addr::LOCALHOST).into());
        let mut connection =
            ClientConnection::new(config.clone(), name).map_err(io::Error::other)?;
        while connection.is_handshaking() {
            connection.complete_io(&mut socket)?;
        }
        let reader = socket.try_clone()?;
        let control = socket.try_clone()?;
        let queued = Arc::new(Queued::default());
        let (to_socket, from_tls) = std::sync::mpsc::channel::<Vec<u8>>();
        {
            let queued = queued.clone();
            let mut socket = socket;
            std::thread::spawn(move || {
                for wire in from_tls.iter() {
                    queued.sent(wire.len());
                    if socket.write_all(&wire).is_err() {
                        let _ = socket.shutdown(Shutdown::Both);
                        break;
                    }
                }
                queued.close();
            });
        }
        Ok((
            Arc::new(Tls {
                connection: Mutex::new(connection),
                to_socket: Mutex::new(to_socket),
                queued,
                control,
            }),
            reader,
        ))
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, ClientConnection> {
        self.connection
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// The session's pending records, queued for the socket in order. Called with the session locked.
    fn flush_locked(&self, connection: &mut ClientConnection) -> io::Result<()> {
        if !connection.wants_write() {
            return Ok(());
        }
        let mut wire = Vec::new();
        while connection.wants_write() {
            connection.write_tls(&mut wire)?;
        }
        self.queued.add(wire.len());
        self.to_socket
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .send(wire)
            .map_err(|_| io::Error::from(io::ErrorKind::BrokenPipe))
    }

    /// Plaintext out. Waits, without the lock, while the socket is far behind, so a slow engine slows the client: woken
    /// by the socket's writer as the queue drains.
    fn send(&self, plain: &[u8]) -> io::Result<()> {
        self.queued.wait_for_room()?;
        let mut connection = self.lock();
        connection.writer().write_all(plain)?;
        self.flush_locked(&mut connection)
    }

    fn close_write(&self) -> io::Result<()> {
        let mut connection = self.lock();
        connection.send_close_notify();
        self.flush_locked(&mut connection)
    }

    /// The engine's bytes in, its plaintext appended to `plain`; false once the engine has closed the session.
    fn receive(&self, wire: &[u8], plain: &mut Vec<u8>) -> io::Result<bool> {
        let mut open = true;
        let mut connection = self.lock();
        let mut rest = wire;
        while !rest.is_empty() {
            connection.read_tls(&mut rest)?;
            let state = connection.process_new_packets().map_err(io::Error::other)?;
            let waiting = state.plaintext_bytes_to_read();
            if waiting > 0 {
                let start = plain.len();
                plain.resize(start + waiting, 0);
                connection.reader().read_exact(&mut plain[start..])?;
            }
            if state.peer_has_closed() {
                open = false;
            }
        }
        self.flush_locked(&mut connection)?;
        Ok(open)
    }

    fn shutdown(&self) {
        let _ = self.control.shutdown(Shutdown::Both);
    }
}

/* ------------------------------------------------------------------------------------------------------------------ */
/* The pipe, through Win32: overlapped, so one connection is read and written at the same time from two threads.     */
/* ------------------------------------------------------------------------------------------------------------------ */

type Handle = *mut c_void;

#[repr(C)]
struct Overlapped {
    internal: usize,
    internal_high: usize,
    offset: u32,
    offset_high: u32,
    event: Handle,
}

impl Overlapped {
    fn on(event: &Event) -> Overlapped {
        Overlapped {
            internal: 0,
            internal_high: 0,
            offset: 0,
            offset_high: 0,
            event: event.0,
        }
    }
}

#[repr(C)]
struct SecurityAttributes {
    length: u32,
    descriptor: *mut c_void,
    inherit: i32,
}

extern "system" {
    fn CreateNamedPipeW(
        name: *const u16,
        open_mode: u32,
        pipe_mode: u32,
        max_instances: u32,
        out_buffer: u32,
        in_buffer: u32,
        default_timeout: u32,
        security: *const SecurityAttributes,
    ) -> Handle;
    fn ConnectNamedPipe(pipe: Handle, overlapped: *mut Overlapped) -> i32;
    fn FlushFileBuffers(file: Handle) -> i32;
    fn CreateEventW(
        security: *const c_void,
        manual_reset: i32,
        initial: i32,
        name: *const u16,
    ) -> Handle;
    fn GetOverlappedResult(
        file: Handle,
        overlapped: *mut Overlapped,
        transferred: *mut u32,
        wait: i32,
    ) -> i32;
    fn CancelIoEx(file: Handle, overlapped: *mut Overlapped) -> i32;
    fn ReadFile(
        file: Handle,
        buffer: *mut u8,
        len: u32,
        read: *mut u32,
        overlapped: *mut Overlapped,
    ) -> i32;
    fn WriteFile(
        file: Handle,
        buffer: *const u8,
        len: u32,
        written: *mut u32,
        overlapped: *mut Overlapped,
    ) -> i32;
    fn CloseHandle(handle: Handle) -> i32;
    fn WaitForMultipleObjects(
        count: u32,
        handles: *const Handle,
        wait_all: i32,
        milliseconds: u32,
    ) -> u32;
    fn FindFirstChangeNotificationW(path: *const u16, watch_subtree: i32, filter: u32) -> Handle;
    fn FindNextChangeNotification(handle: Handle) -> i32;
    fn FindCloseChangeNotification(handle: Handle) -> i32;
    fn GetCurrentProcess() -> Handle;
    fn LocalFree(memory: *mut c_void) -> *mut c_void;
}

#[link(name = "advapi32")]
extern "system" {
    fn OpenProcessToken(process: Handle, access: u32, token: *mut Handle) -> i32;
    fn GetTokenInformation(
        token: Handle,
        class: u32,
        info: *mut c_void,
        len: u32,
        needed: *mut u32,
    ) -> i32;
    fn ConvertSidToStringSidW(sid: *mut c_void, text: *mut *mut u16) -> i32;
    fn GetSecurityInfo(
        handle: Handle,
        object_type: u32,
        info: u32,
        owner: *mut *mut c_void,
        group: *mut *mut c_void,
        dacl: *mut *mut c_void,
        sacl: *mut *mut c_void,
        descriptor: *mut *mut c_void,
    ) -> u32;
    fn ConvertStringSecurityDescriptorToSecurityDescriptorW(
        sddl: *const u16,
        revision: u32,
        descriptor: *mut *mut c_void,
        size: *mut u32,
    ) -> i32;
}

const PIPE_ACCESS_DUPLEX: u32 = 0x0000_0003;
const FILE_FLAG_OVERLAPPED: u32 = 0x4000_0000;
const FILE_FLAG_FIRST_PIPE_INSTANCE: u32 = 0x0008_0000;
const PIPE_TYPE_MESSAGE: u32 = 0x0000_0004;
const PIPE_READMODE_MESSAGE: u32 = 0x0000_0002;
const PIPE_REJECT_REMOTE_CLIENTS: u32 = 0x0000_0008;
const PIPE_UNLIMITED_INSTANCES: u32 = 255;
const ERROR_BROKEN_PIPE: i32 = 109;
const ERROR_NO_DATA: i32 = 232;
const ERROR_PIPE_NOT_CONNECTED: i32 = 233;
const ERROR_MORE_DATA: i32 = 234;
const ERROR_PIPE_CONNECTED: i32 = 535;
const ERROR_OPERATION_ABORTED: i32 = 995;
const ERROR_IO_PENDING: i32 = 997;
const WAIT_OBJECT_0: u32 = 0;
const WAIT_OBJECT_1: u32 = 1;
const WAIT_TIMEOUT: u32 = 258;
const INFINITE: u32 = 0xFFFF_FFFF;
const FILE_NOTIFY_CHANGE_FILE_NAME: u32 = 0x0000_0001;
const FILE_NOTIFY_CHANGE_SIZE: u32 = 0x0000_0008;
const FILE_NOTIFY_CHANGE_LAST_WRITE: u32 = 0x0000_0010;

fn last_error() -> i32 {
    io::Error::last_os_error().raw_os_error().unwrap_or(0)
}

fn closed(error: i32) -> bool {
    matches!(
        error,
        ERROR_BROKEN_PIPE | ERROR_NO_DATA | ERROR_PIPE_NOT_CONNECTED | ERROR_OPERATION_ABORTED
    )
}

/// A manual-reset event for one thread's overlapped calls.
struct Event(Handle);

// SAFETY: an event handle is a kernel object usable from any thread; each is used by one thread at a time here.
unsafe impl Send for Event {}

impl Event {
    fn new() -> io::Result<Event> {
        // SAFETY: no name and no security attributes: a fresh unnamed event, owned by the returned value.
        let handle = unsafe { CreateEventW(std::ptr::null(), 1, 0, std::ptr::null()) };
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        Ok(Event(handle))
    }
}

impl Drop for Event {
    fn drop(&mut self) {
        // SAFETY: the handle came from CreateEventW and is closed once.
        unsafe { CloseHandle(self.0) };
    }
}

/// A change notification on the relay folder, signalled when a file in it is made, renamed, removed or written: how
/// `relay/current` changing (a newer relay's start, a stop) reaches a relay waiting for its next client.
struct Watch(Handle);

impl Watch {
    fn on(dir: &Path) -> Option<Watch> {
        use std::os::windows::ffi::OsStrExt;
        let wide: Vec<u16> = dir
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        // SAFETY: `wide` is NUL-terminated; the handle is owned by the returned value and closed once.
        let handle = unsafe {
            FindFirstChangeNotificationW(
                wide.as_ptr(),
                0,
                FILE_NOTIFY_CHANGE_FILE_NAME
                    | FILE_NOTIFY_CHANGE_SIZE
                    | FILE_NOTIFY_CHANGE_LAST_WRITE,
            )
        };
        (!handle.is_null() && handle as isize != -1).then_some(Watch(handle))
    }

    /// Armed again for the next change, which signals it even if it happens before the next wait.
    fn rearm(&self) -> bool {
        // SAFETY: a handle from FindFirstChangeNotificationW, alive while `self` is.
        unsafe { FindNextChangeNotification(self.0) != 0 }
    }
}

// SAFETY: a change-notification handle is a kernel object usable from any thread; one thread waits on it here.
unsafe impl Send for Watch {}

impl Drop for Watch {
    fn drop(&mut self) {
        // SAFETY: the handle came from FindFirstChangeNotificationW and is closed once.
        unsafe { FindCloseChangeNotification(self.0) };
    }
}

/// The security the pipe gets as its first instance is made: owned by this account (named, rather than the token's
/// default owner, which is the Administrators group in an elevated run), and open to this account and SYSTEM, nobody
/// else. `sid` is this account's, which [`join`] looks for as the owner of a pipe it would join.
struct Security {
    attributes: SecurityAttributes,
    sid: String,
}

impl Security {
    fn this_account() -> io::Result<Security> {
        let sid = account_sid()?;
        let sddl: Vec<u16> = format!("O:{sid}D:P(A;;GA;;;{sid})(A;;GA;;;SY)")
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let mut descriptor: *mut c_void = std::ptr::null_mut();
        // SAFETY: `sddl` is NUL-terminated; the descriptor is allocated by the call and kept for the process's life.
        if unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl.as_ptr(),
                1,
                &mut descriptor,
                std::ptr::null_mut(),
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(Security {
            attributes: SecurityAttributes {
                length: std::mem::size_of::<SecurityAttributes>() as u32,
                descriptor,
                inherit: 0,
            },
            sid,
        })
    }
}

/// This process's account, as an SDDL SID string (`S-1-5-21-…`).
fn account_sid() -> io::Result<String> {
    const TOKEN_QUERY: u32 = 0x0008;
    const TOKEN_USER: u32 = 1;
    let mut token: Handle = std::ptr::null_mut();
    // SAFETY: the pseudo-handle of this process; the token handle is closed below.
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let mut needed = 0u32;
    // SAFETY: a size query with no buffer; the call writes only `needed`.
    unsafe { GetTokenInformation(token, TOKEN_USER, std::ptr::null_mut(), 0, &mut needed) };
    // Pointer-aligned storage: TOKEN_USER starts with the SID's pointer.
    let mut info = vec![
        0usize;
        (needed as usize)
            .div_ceil(std::mem::size_of::<usize>())
            .max(1)
    ];
    // SAFETY: `info` holds at least `needed` bytes.
    let ok = unsafe {
        GetTokenInformation(
            token,
            TOKEN_USER,
            info.as_mut_ptr().cast(),
            needed,
            &mut needed,
        )
    };
    // SAFETY: closed once; the SID lives in `info`, not in the token.
    unsafe { CloseHandle(token) };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    // `info` holds the SID the pointer names, alive for the call.
    sid_text(info[0] as *mut c_void)
}

/// A SID as SDDL spells it (`S-1-5-21-…`). `sid` must point at a valid SID for the call.
fn sid_text(sid: *mut c_void) -> io::Result<String> {
    let mut text: *mut u16 = std::ptr::null_mut();
    // SAFETY: the caller hands a valid SID; the string is freed with LocalFree below.
    if unsafe { ConvertSidToStringSidW(sid, &mut text) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let mut len = 0usize;
    // SAFETY: a NUL-terminated string the call allocated; read up to its NUL, then freed once.
    let sid = unsafe {
        while *text.add(len) != 0 {
            len += 1;
        }
        let sid = String::from_utf16_lossy(std::slice::from_raw_parts(text, len));
        LocalFree(text.cast());
        sid
    };
    Ok(sid)
}

fn create_instance(name: &[u16], first: bool, security: &Security) -> io::Result<Pipe> {
    let open = PIPE_ACCESS_DUPLEX
        | FILE_FLAG_OVERLAPPED
        | if first {
            FILE_FLAG_FIRST_PIPE_INSTANCE
        } else {
            0
        };
    let mode = PIPE_TYPE_MESSAGE | PIPE_READMODE_MESSAGE | PIPE_REJECT_REMOTE_CLIENTS;
    // SAFETY: `name` is NUL-terminated and the security attributes outlive the call.
    let handle = unsafe {
        CreateNamedPipeW(
            name.as_ptr(),
            open,
            mode,
            PIPE_UNLIMITED_INSTANCES,
            PIPE_BUFFER,
            PIPE_BUFFER,
            0,
            &security.attributes,
        )
    };
    if handle as isize == -1 {
        return Err(io::Error::last_os_error());
    }
    Ok(Pipe(handle))
}

/// What one read of the pipe brought.
enum Got {
    Bytes(usize),
    /// A zero-length message: the client closed its writing half.
    EndOfMessages,
    /// The client is gone.
    Closed,
}

/// One instance of the pipe, read from one thread and written from another.
struct Pipe(Handle);

// SAFETY: a pipe handle opened for overlapped I/O takes concurrent reads and writes from different threads, each with
// its own OVERLAPPED and event, which is how every method here uses it.
unsafe impl Send for Pipe {}
unsafe impl Sync for Pipe {}

impl Pipe {
    /// Wait for a client, or for `stop` to say give up: true once one has connected. `stop` is asked once now and again
    /// each time `watch` (the relay folder) changes; without a watch, every LOOK_EVERY_MS.
    fn accept(
        &self,
        event: &Event,
        watch: Option<&Watch>,
        stop: &dyn Fn() -> bool,
    ) -> io::Result<bool> {
        let mut overlapped = Overlapped::on(event);
        // SAFETY: `overlapped` and its event stay alive until the operation is complete or cancelled below.
        if unsafe { ConnectNamedPipe(self.0, &mut overlapped) } == 0 {
            match last_error() {
                ERROR_PIPE_CONNECTED => return Ok(true),
                // A client opened this instance and closed it again before it was waited on: a presence probe (the
                // machine agent's existsSync opens the pipe) between this instance's making and this call. A client
                // like any other, which serve() finds gone at its first read; before 2026-12-15 it ended the relay.
                ERROR_NO_DATA => return Ok(true),
                ERROR_IO_PENDING => {}
                error => return Err(io::Error::from_raw_os_error(error)),
            }
        }
        let give_up = |overlapped: &mut Overlapped| {
            let mut transferred = 0u32;
            // SAFETY: cancel the pending connect, then wait for it to end before `overlapped` goes away.
            unsafe {
                CancelIoEx(self.0, overlapped);
                GetOverlappedResult(self.0, overlapped, &mut transferred, 1);
            }
        };
        // A change before the watch was made is not signalled on it: the file is read once before waiting.
        if stop() {
            give_up(&mut overlapped);
            return Ok(false);
        }
        let handles = [event.0, watch.map_or(std::ptr::null_mut(), |watch| watch.0)];
        let (mut count, mut wait) = match watch {
            Some(_) => (2, INFINITE),
            None => (1, LOOK_EVERY_MS),
        };
        // allow(product-polling): only where the relay folder cannot be watched: `relay/current` is then read every LOOK_EVERY_MS; a watched folder makes this an INFINITE wait on the client and the folder's change.
        loop {
            // SAFETY: both handles belong to live objects (the connect's event, the folder's watch) for the call.
            match unsafe { WaitForMultipleObjects(count, handles.as_ptr(), 0, wait) } {
                WAIT_OBJECT_0 => {
                    let mut transferred = 0u32;
                    // SAFETY: the operation has completed; this reads its status.
                    if unsafe { GetOverlappedResult(self.0, &mut overlapped, &mut transferred, 0) }
                        == 0
                    {
                        return Err(io::Error::last_os_error());
                    }
                    return Ok(true);
                }
                WAIT_OBJECT_1 | WAIT_TIMEOUT => {
                    // Armed again before the file is read, so a change after the read signals the next wait. A watch
                    // that cannot be armed again leaves the look on its timer.
                    if count == 2 && !watch.is_some_and(Watch::rearm) {
                        (count, wait) = (1, LOOK_EVERY_MS);
                    }
                    if stop() {
                        give_up(&mut overlapped);
                        return Ok(false);
                    }
                }
                _ => {
                    let error = io::Error::last_os_error();
                    // The connect is still pending on `overlapped`, which must not go away under it.
                    give_up(&mut overlapped);
                    return Err(error);
                }
            }
        }
    }

    /// The pipe's owner, as SDDL spells a SID: one owner for every instance of a name, set as its first was made.
    fn owner(&self) -> io::Result<String> {
        const SE_KERNEL_OBJECT: u32 = 6;
        const OWNER_SECURITY_INFORMATION: u32 = 0x0000_0001;
        let mut owner: *mut c_void = std::ptr::null_mut();
        let mut descriptor: *mut c_void = std::ptr::null_mut();
        // SAFETY: a handle this value owns (a server end has READ_CONTROL); `owner` points into `descriptor`, which the
        // call allocates and which is freed once below, after the owner has been read.
        let status = unsafe {
            GetSecurityInfo(
                self.0,
                SE_KERNEL_OBJECT,
                OWNER_SECURITY_INFORMATION,
                &mut owner,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                &mut descriptor,
            )
        };
        if status != 0 {
            return Err(io::Error::from_raw_os_error(status as i32));
        }
        let text = if owner.is_null() {
            Err(io::Error::other("the pipe has no owner"))
        } else {
            sid_text(owner)
        };
        // SAFETY: allocated by GetSecurityInfo above, freed once.
        unsafe { LocalFree(descriptor) };
        text
    }

    fn read(&self, event: &Event, buffer: &mut [u8]) -> io::Result<Got> {
        let mut overlapped = Overlapped::on(event);
        let len = buffer.len().min(u32::MAX as usize) as u32;
        // SAFETY: `buffer` and `overlapped` outlive the operation, which GetOverlappedResult waits for.
        if unsafe {
            ReadFile(
                self.0,
                buffer.as_mut_ptr(),
                len,
                std::ptr::null_mut(),
                &mut overlapped,
            )
        } == 0
        {
            match last_error() {
                ERROR_IO_PENDING | ERROR_MORE_DATA => {}
                error if closed(error) => return Ok(Got::Closed),
                error => return Err(io::Error::from_raw_os_error(error)),
            }
        }
        let mut transferred = 0u32;
        // SAFETY: waits for the read above to finish.
        if unsafe { GetOverlappedResult(self.0, &mut overlapped, &mut transferred, 1) } == 0 {
            return match last_error() {
                // A message longer than the buffer: this much now, the rest on the next read.
                ERROR_MORE_DATA => Ok(Got::Bytes(transferred as usize)),
                error if closed(error) => Ok(Got::Closed),
                error => Err(io::Error::from_raw_os_error(error)),
            };
        }
        Ok(if transferred == 0 {
            Got::EndOfMessages
        } else {
            Got::Bytes(transferred as usize)
        })
    }

    /// Every byte of `data` as messages (an empty `data` is one zero-length message: the end, to the client). False
    /// when the client is gone.
    fn write_all(&self, event: &Event, data: &[u8]) -> io::Result<bool> {
        let mut offset = 0usize;
        loop {
            let chunk = &data[offset..data.len().min(offset + PIPE_BUFFER as usize)];
            let mut overlapped = Overlapped::on(event);
            // SAFETY: `chunk` and `overlapped` outlive the operation, which GetOverlappedResult waits for.
            if unsafe {
                WriteFile(
                    self.0,
                    chunk.as_ptr(),
                    chunk.len() as u32,
                    std::ptr::null_mut(),
                    &mut overlapped,
                )
            } == 0
            {
                match last_error() {
                    ERROR_IO_PENDING => {}
                    error if closed(error) => return Ok(false),
                    error => return Err(io::Error::from_raw_os_error(error)),
                }
            }
            let mut transferred = 0u32;
            // SAFETY: waits for the write above to finish.
            if unsafe { GetOverlappedResult(self.0, &mut overlapped, &mut transferred, 1) } == 0 {
                let error = last_error();
                return if closed(error) {
                    Ok(false)
                } else {
                    Err(io::Error::from_raw_os_error(error))
                };
            }
            offset += transferred as usize;
            if offset >= data.len() {
                return Ok(true);
            }
        }
    }

    /// Let the client read what is still in the pipe. The connection then ends when the handle closes (Drop), and
    /// deliberately not by DisconnectNamedPipe: docker's client (go-winio) reads the pipe in BYTE mode, where a read
    /// that spans the last data message and the zero-length end swallows the end, so the client reads once more; after
    /// a close that read fails with ERROR_BROKEN_PIPE, which go-winio reads as EOF, but after a disconnect it fails with
    /// ERROR_PIPE_NOT_CONNECTED, which it hands on as an error. That is how every `docker run` reading a volume over
    /// the pipe died at its last byte with "No process is on the other end of the pipe." (nightly run 38128740282's
    /// move back to Docker Desktop), and reproduced on omen: 5000-byte messages read 4096 at a time, 12 of 12.
    fn finish(&self) {
        // SAFETY: a plain call on a handle this value owns; a client that is gone makes it fail, harmlessly.
        unsafe {
            FlushFileBuffers(self.0);
        }
    }

    /// End whatever read or write is pending on this instance, from any thread (theirs ends ERROR_OPERATION_ABORTED,
    /// which reads as Closed): how the client's direction is stopped once the connection is over.
    fn cancel(&self) {
        // SAFETY: a null OVERLAPPED cancels every operation pending on this handle; each waits on its own completion.
        unsafe {
            CancelIoEx(self.0, std::ptr::null_mut());
        }
    }
}

impl Drop for Pipe {
    fn drop(&mut self) {
        // SAFETY: the handle came from CreateNamedPipeW and is closed once.
        unsafe { CloseHandle(self.0) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A pipe of the test's own, so nothing here touches a real relay's.
    fn scratch(tag: &str) -> (String, Vec<u16>) {
        let path = format!(r"\\.\pipe\intentic-relay-test.{tag}.{}", std::process::id());
        let wide = path.encode_utf16().chain(std::iter::once(0)).collect();
        (path, wide)
    }

    /// A client's end, opened as docker opens it.
    fn client(path: &str) -> std::fs::File {
        std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(path)
            .expect("a client opens the pipe")
    }

    #[test]
    fn a_relay_steps_down_for_a_stop_at_once_and_for_a_newer_one_once_it_serves() {
        assert!(!replaced("ic-a.exe", Some("ic-a.exe"), Some("ic-a.exe")));
        assert!(replaced("ic-a.exe", Some(""), Some("ic-a.exe")));
        // Unreadable for a moment (replaced by a delete and a rename): nobody said stop.
        assert!(!replaced("ic-a.exe", None, Some("ic-a.exe")));
        // A newer start named another; that one has not said it holds the pipe yet, or never will.
        assert!(!replaced("ic-a.exe", Some("ic-b.exe"), Some("ic-a.exe")));
        assert!(!replaced("ic-a.exe", Some("ic-b.exe"), None));
        assert!(replaced("ic-a.exe", Some("ic-b.exe"), Some("ic-b.exe")));
    }

    #[test]
    fn a_newer_relay_joins_the_pipe_while_an_older_ones_connection_holds_its_name() {
        let (path, wide) = scratch("join");
        let security = Security::this_account().unwrap();
        // The older relay, replaced: its one instance serves a client (a `docker events` that never ends), and none
        // listens.
        let older = create_instance(&wide, true, &security).unwrap();
        let _events = client(&path);
        assert!(
            !engine_pipe::present(&path),
            "a pipe nobody listens on is not served"
        );
        const ERROR_ACCESS_DENIED: i32 = 5;
        assert_eq!(
            create_instance(&wide, true, &security)
                .err()
                .and_then(|error| error.raw_os_error()),
            Some(ERROR_ACCESS_DENIED),
            "the name is taken while any instance of it is open"
        );
        let started = Instant::now();
        let newer = claim(&wide, &security, &|| true).expect("the newer relay joins");
        assert!(started.elapsed() < Duration::from_secs(2));
        assert!(engine_pipe::present(&path));
        let _docker = client(&path);
        drop(newer);
        drop(older);
    }

    #[test]
    fn the_pipe_is_this_accounts() {
        let (_, wide) = scratch("owner");
        let security = Security::this_account().unwrap();
        let pipe = create_instance(&wide, true, &security).unwrap();
        assert_eq!(pipe.owner().unwrap(), security.sid);
        let joined = join(&wide, &security).expect("this account's own pipe is joined");
        assert_eq!(joined.owner().unwrap(), security.sid);
    }

    #[test]
    fn a_client_gone_before_the_relay_waited_for_it_is_served_like_any_other() {
        let (path, wide) = scratch("probe");
        let security = Security::this_account().unwrap();
        let pipe = create_instance(&wide, true, &security).unwrap();
        // A presence probe (the machine agent's existsSync) between the instance's making and ConnectNamedPipe.
        drop(client(&path));
        let event = Event::new().unwrap();
        assert!(pipe.accept(&event, None, &|| false).unwrap());
        let mut buffer = [0u8; 16];
        assert!(matches!(pipe.read(&event, &mut buffer), Ok(Got::Closed)));
    }

    #[test]
    fn a_pipe_is_not_there_once_its_last_instance_closes() {
        let (path, wide) = scratch("gone");
        let security = Security::this_account().unwrap();
        let pipe = create_instance(&wide, true, &security).unwrap();
        assert!(engine_pipe::present(&path));
        drop(pipe);
        assert!(!engine_pipe::present(&path));
    }
}
