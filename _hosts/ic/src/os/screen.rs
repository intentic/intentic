use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File};
use std::os::unix::fs::{FileTypeExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

use intentic_sway_ipc as ipc;
use serde_json::{json, Value};

use super::Paths;
use crate::sandbox::listing::{self, Seen};
use crate::util::{bail, Fail, Result};

mod sound;
mod wayland;

/* ic os screen serve hands every sandbox a security-context-v1 Wayland socket of its own, unless its owner denied it one
 * in screen-allowed.json.
 * Read-only socket-folder mounts let allow/deny take effect without recreate; contexts block protocols for reading/driving other windows.
 * Reject fullscreen to preserve the amber sandbox frame/name. If the sway watch fails, close sockets and no-longer-allowed windows.
 *
 * EVERY SANDBOX MAY DRAW UNLESS DENIED (2026-12-22). Until then none could until its owner switched it on, so an app
 * opened in a sandbox came up as a video of that sandbox's own desktop, and most owners never met the other way. The
 * owner asked for the native window to be what an app opens in and the video the fallback, here as on a Windows PC
 * (engine/screen.rs). What an ordinary sandbox gets with it is unchanged, and is what makes that a fair default: an amber
 * frame with its name, no keyboard as it opens, never fullscreen, no way to see or drive another window. The file keeps
 * who was denied; an older one, which kept only who was allowed, denies nobody. One that cannot be read lets none draw,
 * since whoever it denied is not known. Trust (below) stays the owner's own press.
 *
 * WHEN IT LOOKS (2026-12-07). The service looks again only when something that decides what it serves changes: Docker's
 * container events (one `docker events` child: a sandbox made, started, stopped, removed, renamed), the grants file and
 * each served socket's folder (inotify), and its own watch on sway falling. A pass that failed (sway's subscription,
 * Docker's listing) is tried again after a backoff from 1 s to a minute. Until then it looked every 3 s for the whole
 * session, two `docker` processes and a status file each time, about 57k processes a day on a machine nobody touched.
 *
 * THE OWNER'S OWN APPS (2026-12-07). The owner's everyday browser lives in a sandbox too, and the rules above made it a
 * stranger on its own screen: no keyboard as it opens, never fullscreen, an amber title over every window. A sandbox the
 * owner trusts (`trusted` in screen-allowed.json, `ic os screen allow <slug> --trusted`, the card's second switch) gets
 * its listener registered under an engine of its own, which sway attests on every window drawn through it and which no
 * client can claim: the sway rules match that engine for a focused window with a hairline frame, and this service leaves
 * its fullscreen alone. Withdrawn, the trusted engine's windows are closed like those of a sandbox no longer allowed:
 * a connection made through the trusted listener keeps its context for as long as it lives. Since the frame no longer
 * tells the system's windows from a sandbox's, Ctrl+Alt+Delete (the session's sandbox-windows.conf) is the key no client
 * can hold or draw: it takes every sandbox window out of fullscreen and brings back the system's bar. Only the owner
 * grants trust: no device tool asks for it, and a command marked as an agent's is refused here ([`set_allowed`]).
 *
 * SOUND (2026-12-07). Each sandbox with a live socket also gets a FIFO beside it, `sound`, whose raw PCM one `pw-cat`
 * plays into the owner's graph as one stream named after the sandbox; it comes and goes with the socket (screen/sound.rs).
 * No sound socket of the owner's is ever served. */

/// The security contexts' engines, what sway tags every window from a sandbox's socket with (`sandbox_engine`): an
/// ordinary sandbox's, and a trusted one's. Defined once for ic and the desktop app (the sway-ipc crate).
pub use ipc::{SANDBOX_ENGINE as ENGINE, TRUSTED_SANDBOX_ENGINE as TRUSTED_ENGINE};

/// The engine a sandbox's listener is registered under, by whether its owner trusts it. Pure.
pub fn engine_for(trusted: bool) -> &'static str {
    if trusted {
        TRUSTED_ENGINE
    } else {
        ENGINE
    }
}

const DOCKER_LIMIT: Duration = Duration::from_secs(20);
/// The longest the service waits before trying again what failed (sway's subscription, Docker's listing).
const LONGEST_RETRY: Duration = Duration::from_secs(60);
/// A burst of events (a sandbox recreated is a die, a destroy, a create and a start) is looked at once, this long after
/// it goes quiet, or this long after it began.
const QUIET: Duration = Duration::from_millis(50);
const BURST_MOST: Duration = Duration::from_millis(250);

/// What wakes the service to look again.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Wake {
    /// A sandbox's container was made, started, stopped, removed or renamed (`docker events`), or Docker came back.
    Docker,
    /// The owner's grants changed (screen-allowed.json, by `ic os screen allow|deny`).
    Grants,
    /// The watch on sway's windows fell.
    Sway,
    /// Something changed in a served sandbox's socket folder: its socket gone, it seems, so it is served afresh.
    Socket,
}

/// Docker's word on containers, the events a sandbox's screen socket follows: one line each, nothing of it read.
const DOCKER_EVENTS: [&str; 15] = [
    "events",
    "--filter",
    "type=container",
    "--filter",
    "event=create",
    "--filter",
    "event=start",
    "--filter",
    "event=die",
    "--filter",
    "event=destroy",
    "--filter",
    "event=rename",
    "--format",
    "{{.Action}}",
];

/// The session's runtime folder for the screen sockets. The directory, rather than its socket, is mounted into a
/// sandbox: a listener replaced after a sway restart then reaches containers already running. Only security-context
/// listeners ever go here, never sway's own socket.
fn session_folder(paths: &Paths) -> PathBuf {
    paths.at(&format!("/run/user/{}/intentic", super::tool::INTENTIC_UID))
}

fn root(paths: &Paths) -> PathBuf {
    session_folder(paths).join("screen")
}

fn grants_file(paths: &Paths) -> PathBuf {
    paths.at("/var/lib/intentic-os/screen-allowed.json")
}

/// A slug can never choose a directory outside this sandbox's own mount. Pure.
pub fn directory(paths: &Paths, slug: &str) -> Result<PathBuf> {
    if !crate::sandbox::is_slug(slug) {
        bail!("{slug:?} is not a sandbox slug; no screen directory was made.");
    }
    Ok(root(paths).join(slug))
}

/// Whether a container runtime lets a Unix socket from the host cross into the sandbox: not Kata's microVM, where it
/// would take waypipe over vsock, which is not built. The one answer both the run policy and the service use. Pure.
pub fn shares_sockets(runtime: &str) -> bool {
    !runtime.starts_with("kata")
}

/// The owner's word on this screen, as screen-allowed.json keeps it: `{"allowed": [slug…], "denied": [slug…], "trusted":
/// [slug…]}`. The default, with no file yet, lets every sandbox draw and trusts none.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Grants {
    /// Those the owner let draw by name. None needs that to draw ([`Grants::draws`]); it says who the owner expects
    /// windows from, and an ic from before the default lets exactly these draw.
    pub allowed: BTreeSet<String>,
    /// Those that may not.
    pub denied: BTreeSet<String>,
    /// Those whose windows act as the owner's own apps: always a part of `allowed`.
    pub trusted: BTreeSet<String>,
    /// The file is there and could not be read, so whom it denied is not known: none draws.
    pub(super) unread: bool,
}

impl Grants {
    /// Whether this sandbox may draw, trusted or not: what gets it a socket, and the GPU (policy.rs `gpu_for`).
    pub fn draws(&self, slug: &str) -> bool {
        !self.unread && !self.denied.contains(slug) && crate::sandbox::is_slug(slug)
    }
}

/// The sandboxes denied this screen, and those the owner lets draw by name or trusts. A list that cannot be read, or is
/// not one, lets none draw; a file from before the tier (no `trusted`) trusts none; a slug trusted but not allowed is not
/// trusted. Pure.
fn grants_in(text: Option<Value>) -> Grants {
    let slugs = |key: &str| -> Option<BTreeSet<String>> {
        let Some(list) = text.as_ref()?.as_object()?.get(key) else {
            return Some(BTreeSet::new());
        };
        Some(
            list.as_array()?
                .iter()
                .filter_map(Value::as_str)
                .filter(|slug| crate::sandbox::is_slug(slug))
                .map(str::to_string)
                .collect(),
        )
    };
    let (Some(allowed), Some(denied), Some(trusted)) =
        (slugs("allowed"), slugs("denied"), slugs("trusted"))
    else {
        return Grants {
            unread: true,
            ..Grants::default()
        };
    };
    let allowed: BTreeSet<String> = allowed.difference(&denied).cloned().collect();
    let trusted = trusted.intersection(&allowed).cloned().collect();
    Grants {
        allowed,
        denied,
        trusted,
        unread: false,
    }
}

/// What screen-allowed.json holds for `grants`. `allowed` whole, the trusted among them: an ic from before the default or
/// the tier reads that list alone, and lets those draw. Pure.
fn grants_text(grants: &Grants) -> String {
    format!(
        "{}\n",
        json!({ "allowed": grants.allowed, "denied": grants.denied, "trusted": grants.trusted })
    )
}

pub fn grants(paths: &Paths) -> Grants {
    match fs::read_to_string(grants_file(paths)) {
        Ok(text) => grants_in(serde_json::from_str(&text).ok()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Grants::default(),
        Err(_) => grants_in(None),
    }
}

fn private_directory(path: &Path) -> Result<()> {
    match fs::create_dir(path) {
        Ok(()) => (),
        Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => (),
        Err(err) => bail!("Could not make {}: {err}.", path.display()),
    }
    let metadata = fs::symlink_metadata(path).map_err(|err| Fail(err.to_string()))?;
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        bail!("{} must be a directory, not a link.", path.display());
    }
    // connect/recreate can run as root; Docker must never get to create a root-owned mount source for us.
    let uid = super::tool::INTENTIC_UID;
    std::os::unix::fs::chown(path, Some(uid), Some(uid))
        .and_then(|()| fs::set_permissions(path, fs::Permissions::from_mode(0o700)))
        .map_err(|err| {
            Fail(format!(
                "Could not give {} to intentic: {err}.",
                path.display()
            ))
        })
}

fn prepare_root(paths: &Paths) -> Result<()> {
    private_directory(&session_folder(paths))?;
    private_directory(&root(paths))
}

/// Called before docker run, even when sway has not started yet.
pub fn prepare_directory(paths: &Paths, slug: &str) -> Result<PathBuf> {
    let directory = directory(paths, slug)?;
    prepare_root(paths)?;
    private_directory(&directory)?;
    Ok(directory)
}

/// One socket to serve. A change of tier is a different socket: the listener's engine is fixed when sway registers it.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Sandbox {
    slug: String,
    id: String,
    trusted: bool,
}

/// The running primary containers whose sockets can cross the container boundary and that may draw.
/// Docker's runtime is inspected rather than guessed from today's policy: containers started under yesterday's policy
/// may still run. Pure.
fn wanted(seen: &[Seen], inspected: &str, grants: &Grants) -> BTreeMap<String, Sandbox> {
    let containers: BTreeMap<&str, (&str, &str)> = inspected
        .lines()
        .filter_map(|line| {
            let mut fields = line.split('\t');
            Some((
                fields.next()?.trim_start_matches('/'),
                (fields.next()?, fields.next()?),
            ))
        })
        .collect();
    seen.iter()
        .filter(|sandbox| sandbox.running && grants.draws(&sandbox.slug))
        .filter_map(|sandbox| {
            let (id, runtime) = containers.get(sandbox.container.as_str())?;
            (!id.is_empty() && shares_sockets(runtime)).then(|| {
                (
                    sandbox.slug.clone(),
                    Sandbox {
                        slug: sandbox.slug.clone(),
                        id: (*id).to_string(),
                        trusted: grants.trusted.contains(&sandbox.slug),
                    },
                )
            })
        })
        .collect()
}

/// A replacement container with the same slug needs a new instance id. A listener whose pathname vanished also
/// needs replacing, even while its old fd still exists in sway. Pure.
fn changes(
    wanted: &BTreeMap<String, Sandbox>,
    served: &BTreeMap<String, Sandbox>,
    present: &BTreeSet<String>,
) -> (Vec<String>, Vec<Sandbox>) {
    let remove = served
        .iter()
        .filter(|(slug, sandbox)| wanted.get(*slug) != Some(*sandbox) || !present.contains(*slug))
        .map(|(slug, _)| slug.clone())
        .collect();
    let start = wanted
        .iter()
        .filter(|(slug, sandbox)| served.get(*slug) != Some(*sandbox) || !present.contains(*slug))
        .map(|(_, sandbox)| sandbox.clone())
        .collect();
    (remove, start)
}

/// What sway is told about one window: nothing for a window that is not a sandbox's; one of a sandbox that may not draw
/// (or no more) is closed, and so is one drawn through a trusted listener once its sandbox
/// is trusted no longer; an ordinary sandbox's window is taken out of fullscreen, where it would hide the bar and its
/// own frame and pass for the system; a trusted one's is left as it is. The sandbox and its tier are the ones sway
/// attests, never the window's own app id. A window of a sandbox trusted since it connected keeps the ordinary rules:
/// its connection was made through the ordinary listener. Pure.
fn window_rules(window: &Value, grants: &Grants) -> Vec<String> {
    let Some(tier) = ipc::sandbox_tier(window) else {
        return Vec::new();
    };
    let Some(id) = window["id"].as_i64().filter(|id| *id > 0) else {
        return Vec::new();
    };
    let Some(slug) = window["sandbox_app_id"]
        .as_str()
        .filter(|slug| grants.draws(slug))
    else {
        return vec![format!("[con_id={id}] kill")];
    };
    match tier {
        ipc::Tier::Trusted if !grants.trusted.contains(slug) => {
            vec![format!("[con_id={id}] kill")]
        }
        ipc::Tier::Trusted => Vec::new(),
        ipc::Tier::Ordinary if window["fullscreen_mode"].as_u64().unwrap_or(0) > 0 => {
            vec![format!("[con_id={id}] fullscreen disable")]
        }
        ipc::Tier::Ordinary => Vec::new(),
    }
}

/// The rules for every window on screen. Pure.
fn tree_rules(tree: &Value, grants: &Grants) -> Vec<String> {
    ipc::windows(tree)
        .into_iter()
        .flat_map(|window| window_rules(window, grants))
        .collect()
}

fn enforce(sway: &Path, commands: &[String]) {
    if !commands.is_empty() {
        // A window that closed meanwhile refuses its command; the rest still ran, and the next look covers it.
        let _ = ipc::command(sway, &commands.join("; "));
    }
}

/// The sockets handed out, with the listener that keeps each accepting. Shared with the watch, which closes them all
/// the moment it stops.
type Served = Arc<Mutex<BTreeMap<String, (Sandbox, wayland::Listener)>>>;

/// Subscribe to sway's window events and hold every new or changed sandbox window to its rules on a thread of its
/// own, so a fullscreen request is taken back as sway reports it rather than at the next look. Returns once the
/// subscription stands; `watching` goes false, and every socket closes, the moment it falls.
fn watch(
    paths: &Paths,
    sway: &Path,
    served: &Served,
    watching: &Arc<AtomicBool>,
    wake: &mpsc::Sender<Wake>,
) -> Result<()> {
    let mut events = ipc::subscribe(sway, &["window"]).map_err(|err| {
        Fail(format!(
            "The screen service could not watch sway's windows: {err}."
        ))
    })?;
    watching.store(true, Ordering::SeqCst);
    let (paths, sway, served, watching, wake) = (
        paths.clone(),
        sway.to_path_buf(),
        Arc::clone(served),
        Arc::clone(watching),
        wake.clone(),
    );
    std::thread::spawn(move || {
        while let Ok((kind, event)) = ipc::read_frame(&mut events) {
            if kind == ipc::EVENT_WINDOW {
                enforce(&sway, &window_rules(&event["container"], &grants(&paths)));
            }
        }
        // Closed before the flag drops, so no socket outlives the rules even for a moment.
        served.lock().expect("served").clear();
        watching.store(false, Ordering::SeqCst);
        // The main loop wakes to it: sway gone means the compositor is too, which its next roundtrip finds.
        let _ = wake.send(Wake::Sway);
    });
    Ok(())
}

/// Every sandbox on the machine, and `docker inspect`'s name, id and runtime for each one running.
fn look() -> Result<(Vec<Seen>, String)> {
    let seen = listing::seen()?;
    let running: Vec<&str> = seen
        .iter()
        .filter(|sandbox| sandbox.running)
        .map(|sandbox| sandbox.container.as_str())
        .collect();
    if running.is_empty() {
        return Ok((seen, String::new()));
    }
    let mut args = vec![
        "inspect",
        "--format",
        "{{.Name}}\t{{.Id}}\t{{.HostConfig.Runtime}}",
    ];
    args.extend(running);
    let ran = crate::docker::capture_bounded(&args, DOCKER_LIMIT)?;
    if ran.timed_out || ran.code != Some(0) {
        bail!(
            "Docker could not identify the running sandboxes; their screen listeners were closed."
        );
    }
    Ok((seen, ran.stdout))
}

fn socket_exists(directory: &Path) -> bool {
    fs::symlink_metadata(directory.join("wayland-0"))
        .is_ok_and(|metadata| metadata.file_type().is_socket())
}

/// One row per sandbox on the machine: whether it may draw (`allowed`), whether they trust it with their own apps, the
/// devices they hand it (devices.rs, so System settings' one read of them shows those switches too), and whether it
/// has a live socket now; `own` is said of the machine's own (own_sandbox.rs) alone. Pure but for the socket's file, which
/// `socket` answers.
fn rows(
    seen: &[Seen],
    grants: &Grants,
    devices: &super::devices::Grants,
    own: Option<&str>,
    socket: impl Fn(&Seen) -> bool,
) -> Vec<Value> {
    seen.iter()
        .map(|sandbox| {
            let allowed = grants.draws(&sandbox.slug);
            let mut row = json!({
                "slug": sandbox.slug,
                "allowed": allowed,
                "trusted": grants.trusted.contains(&sandbox.slug),
                "controllers": devices.controllers.contains(&sandbox.slug),
                "kvm": devices.kvm.contains(&sandbox.slug),
                "socket": sandbox.running && allowed && socket(sandbox),
            });
            if own == Some(sandbox.slug.as_str()) {
                row["own"] = json!(true);
            }
            row
        })
        .collect()
}

fn body(reason: Option<&str>, rows: Vec<Value>) -> Value {
    json!({ "available": reason.is_none(), "reason": reason, "sandboxes": rows })
}

/// The status with the screen's share of graphics memory (devices/gpu_memory.rs): `gpuMemory` beside `sandboxes`, and on
/// each row the sandbox's cap and use per region, null for one not held to a cap now (it does not draw, or does not
/// run). Pure.
fn with_gpu_memory(mut value: Value, top: Value, capped: &BTreeMap<String, Value>) -> Value {
    if let Some(rows) = value["sandboxes"].as_array_mut() {
        for row in rows {
            let part = row["slug"]
                .as_str()
                .and_then(|slug| capped.get(slug))
                .cloned()
                .unwrap_or(Value::Null);
            row["gpuMemory"] = part;
        }
    }
    value["gpuMemory"] = top;
    value
}

fn record(paths: &Paths, body: &Value) -> Result<()> {
    super::write_atomic(
        &root(paths).join("status.json"),
        format!("{body}\n").as_bytes(),
    )
}

/// The lock is also a liveness check for callers outside sway's environment. A killed server releases it immediately;
/// a leftover socket file alone must never claim the screen is available.
fn serving(paths: &Paths) -> bool {
    File::open(root(paths).join("serve.lock"))
        .is_ok_and(|file| matches!(file.try_lock(), Err(std::fs::TryLockError::WouldBlock)))
}

const NOT_RUNNING: &str = "The screen service is not running.";

/// `ic os screen status [--json]`: `{"available", "reason", "sandboxes": [{"slug", "allowed", "trusted", "controllers",
/// "kvm", "socket", "gpuMemory"}], "gpuMemory"}` (the contract's IntenticOsScreenStatusSchema), every sandbox on this
/// machine whether it may draw or not, so System settings can offer the switches for each, and the graphics memory the
/// screen keeps with each drawing sandbox's cap.
pub fn status(json: bool) -> Result<()> {
    if json {
        crate::ui::send_human_to_stderr();
    }
    super::sway::require_screen()?;
    let paths = Paths::here();
    let seen = listing::seen();
    let recorded = super::read_json(&root(&paths).join("status.json"));
    let reason = if let Err(err) = &seen {
        Some(err.0.clone())
    } else if !serving(&paths) {
        Some(
            recorded
                .as_ref()
                .filter(|value| value["available"] == false)
                .and_then(|value| value["reason"].as_str())
                .unwrap_or(NOT_RUNNING)
                .to_string(),
        )
    } else {
        recorded
            .as_ref()
            .and_then(|value| value["reason"].as_str())
            .map(str::to_string)
    };
    let registered: BTreeSet<String> = recorded
        .as_ref()
        .and_then(|value| value["sandboxes"].as_array())
        .into_iter()
        .flatten()
        .filter(|sandbox| sandbox["socket"] == true)
        .filter_map(|sandbox| sandbox["slug"].as_str().map(str::to_string))
        .collect();
    let seen = seen.unwrap_or_default();
    let grants = grants(&paths);
    let own = super::own_sandbox::slug_of(&paths);
    let (memory, capped) = super::devices::gpu_memory::report(&paths);
    let value = with_gpu_memory(
        body(
            reason.as_deref(),
            rows(
                &seen,
                &grants,
                &super::devices::grants(&paths),
                own.as_deref(),
                |sandbox| {
                    reason.is_none()
                        && registered.contains(&sandbox.slug)
                        && directory(&paths, &sandbox.slug).is_ok_and(|dir| socket_exists(&dir))
                },
            ),
        ),
        memory,
        &capped,
    );
    if json {
        super::emit_json(&value);
    } else {
        if let Some(reason) = value["reason"].as_str() {
            crate::ui::note(reason);
        }
        for line in memory_lines(&value) {
            crate::ui::note(&line);
        }
        let list = |slugs: &BTreeSet<String>| {
            slugs
                .iter()
                .map(String::as_str)
                .collect::<Vec<_>>()
                .join(", ")
        };
        crate::ui::note(&if grants.unread {
            "The list of sandboxes that may show windows here could not be read, so none may. Allowing or denying one starts it again.".to_string()
        } else if grants.denied.is_empty() {
            "Every sandbox may show windows on this screen.".to_string()
        } else {
            format!(
                "Every sandbox may show windows on this screen but {}.",
                list(&grants.denied)
            )
        });
        if !grants.trusted.is_empty() {
            crate::ui::note(&format!(
                "Their windows act as your own apps: {}.",
                list(&grants.trusted)
            ));
        }
    }
    Ok(())
}

/// The graphics memory part of the status in words: what the screen keeps of each region and what a drawing sandbox may
/// hold there, or why it keeps none, then each capped sandbox's use. Pure.
fn memory_lines(value: &Value) -> Vec<String> {
    use super::devices::gpu_memory::size;
    let memory = &value["gpuMemory"];
    if memory["available"] != true {
        return memory["reason"]
            .as_str()
            .map(str::to_string)
            .into_iter()
            .collect();
    }
    let bytes = |part: &Value| part.as_u64().map(size);
    let mut said: Vec<String> = memory["regions"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|region| {
            let capacity = region["capacity"].as_u64()?;
            let reserve = region["reserve"].as_u64()?;
            Some(format!(
                "Graphics memory kept for the screen: {} of {} ({}), {} in use there now; a sandbox that draws may hold {} of it.",
                size(reserve),
                size(capacity),
                region["region"].as_str().unwrap_or("?"),
                bytes(&region["used"]).unwrap_or_else(|| "nothing".into()),
                size(capacity - reserve),
            ))
        })
        .collect();
    for row in value["sandboxes"].as_array().into_iter().flatten() {
        for part in row["gpuMemory"].as_array().into_iter().flatten() {
            said.push(format!(
                "{} holds {} of graphics memory ({}), at most {}.",
                row["slug"].as_str().unwrap_or("?"),
                bytes(&part["used"]).unwrap_or_else(|| "none".into()),
                part["region"].as_str().unwrap_or("?"),
                bytes(&part["max"]).unwrap_or_else(|| "all of it (no cap now)".into()),
            ));
        }
    }
    said
}

/// What the owner says of one sandbox on this screen.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Leave {
    /// It may not draw (`deny`).
    None,
    /// It may draw, as an ordinary sandbox: amber frame, no keyboard as it opens, never fullscreen (`allow`).
    Ordinary,
    /// It may draw, as the owner's own apps (`allow --trusted`).
    Trusted,
}

/// The grants after `leave` for `slug`; a list nobody could read starts again from it. Pure.
fn granted(mut grants: Grants, slug: &str, leave: Leave) -> Grants {
    grants.unread = false;
    if leave == Leave::None {
        grants.allowed.remove(slug);
        grants.denied.insert(slug.to_string());
    } else {
        grants.allowed.insert(slug.to_string());
        grants.denied.remove(slug);
    }
    if leave == Leave::Trusted {
        grants.trusted.insert(slug.to_string());
    } else {
        grants.trusted.remove(slug);
    }
    grants
}

/// What the machine agent marks every command it starts with (the machine's tools/shell.ts `AGENT_COMMAND_ENV`).
const AGENT_COMMAND: &str = "INTENTIC_AGENT_COMMAND";

/// Whether this run was started by an agent's command, by the mark the machine agent puts on each. A hint rather than a
/// boundary (a command can unset it), which keeps an agent that means well from granting trust the owner never gave:
/// the agent's own tools hold no screen verb, and its shell refuses this one before it runs. Pure.
fn agent_asked(mark: Option<&std::ffi::OsStr>) -> bool {
    mark.is_some_and(|mark| mark == "1")
}

/// Whether this run came from an agent's command: what refuses every grant only the owner gives (here, and devices.rs).
pub(super) fn from_an_agent() -> bool {
    agent_asked(std::env::var_os(AGENT_COMMAND).as_deref())
}

const OWNER_ONLY: &str = "Only the owner can let a sandbox's windows act as their own apps: in System settings, Windows, or with this command typed at the machine. This command came from an agent, so nothing was changed; ask the owner to turn it on themselves.";

/// What the owner is told after `leave`, given what held before and whether the sandbox runs now. Pure.
fn told(slug: &str, before: &Grants, leave: Leave, running: bool) -> Vec<String> {
    let was_allowed = before.draws(slug);
    let was_trusted = before.trusted.contains(slug);
    let mut said = vec![match leave {
        Leave::None => format!("{slug} may no longer show windows on this computer's screen; any it has open are closed."),
        Leave::Ordinary => format!("{slug} may show windows on this computer's screen, each in an amber frame with its name."),
        Leave::Trusted => format!("{slug}'s windows act as your own apps on this computer's screen: they open ready to type into, may fill the screen, and have no amber frame. Ctrl+Alt+Delete always brings back the bar and takes any window out of full screen."),
    }];
    if leave == Leave::Ordinary && was_trusted {
        said.push("The windows it has open now close; opened again, they wear the frame.".into());
    }
    if leave == Leave::Trusted && was_allowed && !was_trusted && running {
        said.push(
            "Windows it already shows keep the frame until the app showing them is started again."
                .into(),
        );
    }
    if leave != Leave::None && !was_allowed && running {
        // policy.rs `gpu_for`: the render nodes go on the run line, read when it is built.
        said.push(format!("{slug} is running: it gets this computer's graphics card once a recreate gives it one (ic sandbox update {slug})."));
    }
    said
}

/// `ic os screen allow [--trusted]|deny <slug>`: the owner's word on whether a sandbox may draw, and whether its windows
/// act as their own apps. Taken up by the running service within a few seconds: a socket opens, is registered again
/// under the other tier, or closes along with every window the sandbox has open.
pub fn set_allowed(slug: &str, leave: Leave) -> Result<()> {
    super::sway::require_screen()?;
    if !crate::sandbox::is_slug(slug) {
        bail!("{slug:?} is not a sandbox slug.");
    }
    if leave == Leave::Trusted && from_an_agent() {
        bail!("{OWNER_ONLY}");
    }
    let paths = Paths::here();
    // Denying needs no sandbox there: one not made yet can be denied before it draws.
    let running = if leave == Leave::None {
        false
    } else {
        match listing::seen()?.iter().find(|sandbox| sandbox.slug == slug) {
            Some(sandbox) => sandbox.running,
            None => bail!("There is no sandbox called {slug} on this computer."),
        }
    };
    let before = keep(&paths, slug, leave)?;
    let mut said = told(slug, &before, leave, running).into_iter();
    if let Some(verdict) = said.next() {
        crate::ui::done(&verdict);
    }
    for more in said {
        crate::ui::note(&more);
    }
    Ok(())
}

/// Writes it down and answers what held before. A sandbox that is not made yet is given its leave this way, so its first
/// window has it (own_sandbox.rs).
pub(super) fn keep(paths: &Paths, slug: &str, leave: Leave) -> Result<Grants> {
    let before = grants(paths);
    let after = granted(before.clone(), slug, leave);
    if after != before {
        super::write_atomic(&grants_file(paths), grants_text(&after).as_bytes())?;
    }
    Ok(before)
}

pub fn serve() -> Result<()> {
    let paths = Paths::here();
    super::sway::require_screen()?;
    prepare_root(&paths)?;
    let lock =
        File::create(root(&paths).join("serve.lock")).map_err(|err| Fail(err.to_string()))?;
    lock.try_lock().map_err(|err| {
        Fail(format!(
            "The screen service is already running, or its lock is unavailable: {err}."
        ))
    })?;
    record(
        &paths,
        &body(
            Some("The screen service is connecting to sway."),
            Vec::new(),
        ),
    )?;
    let result = serve_session(&paths);
    if let Err(err) = &result {
        record(&paths, &body(Some(&err.0), Vec::new()))?;
    }
    result
}

/// The first sway that names a window's security context, which the sandbox-window rules match on (sway 1.11).
const MARKING_SWAY: (u64, u64) = (1, 11);

fn serve_session(paths: &Paths) -> Result<()> {
    let sway = super::sway::require_socket()?;
    // An older sway would show sandbox windows with no frame and no name: indistinguishable from the system's own.
    let version = ipc::request(&sway, ipc::GET_VERSION, "").map_err(|err| {
        Fail(format!(
            "The screen service could not ask sway its version: {err}."
        ))
    })?;
    if !ipc::at_least(&version, MARKING_SWAY.0, MARKING_SWAY.1) {
        bail!(
            "sway {} cannot mark sandbox windows (that takes {}.{}), so none are shown.",
            version["human_readable"].as_str().unwrap_or("of this age"),
            MARKING_SWAY.0,
            MARKING_SWAY.1
        );
    }
    let mut compositor = wayland::Compositor::connect()?;
    let served: Served = Arc::default();
    let watching = Arc::new(AtomicBool::new(false));
    let (wake, woken) = mpsc::channel();
    follow_docker(wake.clone());
    let grants_folder = grants_file(paths)
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_default();
    let folders = super::events::watch_dirs(vec![(grants_folder, Wake::Grants)], wake.clone());
    if folders.is_none() {
        crate::ui::warn("the owner's screen grants and sockets cannot be watched here, so a change shows with Docker's next event");
    }
    let mut retry = Duration::ZERO;
    // allow(product-polling): each pass blocks on what can change what is served (Docker's container events, the
    // grants file, a served socket's folder, sway's watch falling); the one timer is the retry after sway's subscription or Docker's listing
    // failed, backing off from 1 s to a minute, since nothing announces that they answer again.
    // Each sandbox's sound lives exactly as long as its socket (sound.rs); dropped with this function, it all stops.
    // Its FIFO sits in the socket's folder, which the loop watches, so a FIFO removed is made again at once.
    let mut sound = sound::Bridges::new(paths, sound::How::live());
    loop {
        // The roundtrip finds a compositor gone (the wrapper starts us again with the next session); dropping each
        // close endpoint stops sway accepting through that listener.
        compositor.sync()?;
        let looked = look_once(paths, &sway, &served, &watching, &wake, &mut compositor);
        // Each served socket's folder, so a socket removed is served afresh at once rather than at the next event.
        if let Some(folders) = &folders {
            for slug in served.lock().expect("served").keys() {
                if let Ok(dir) = directory(paths, slug) {
                    folders.add(dir, Wake::Socket);
                }
            }
        }
        match looked {
            Ok(()) => {
                retry = Duration::ZERO;
                sound.keep(
                    paths,
                    &served.lock().expect("served").keys().cloned().collect(),
                );
            }
            Err(err) => {
                sound.keep(paths, &BTreeSet::new());
                record(paths, &body(Some(&err.0), Vec::new()))?;
                retry = (retry * 2).clamp(Duration::from_secs(1), LONGEST_RETRY);
            }
        }
        let woke = if retry.is_zero() {
            woken.recv().ok()
        } else {
            match woken.recv_timeout(retry) {
                Ok(why) => Some(why),
                Err(mpsc::RecvTimeoutError::Timeout) => Some(Wake::Docker),
                Err(mpsc::RecvTimeoutError::Disconnected) => None,
            }
        };
        // Never while this function holds `wake`; said rather than unwrapped.
        if woke.is_none() {
            return Ok(());
        }
        super::events::coalesce(&woken, QUIET, BURST_MOST, |_| {});
    }
}

/// Follow Docker's container events, each one a wake; Docker's restart ends the stream, and its start again is a wake.
fn follow_docker(wake: mpsc::Sender<Wake>) {
    super::events::follow_lines(
        "docker events",
        || crate::docker::command(&DOCKER_EVENTS),
        move |said| match said {
            super::events::Said::Started | super::events::Said::Line(_) => {
                wake.send(Wake::Docker).is_ok()
            }
            super::events::Said::Missing => {
                crate::ui::warn("docker is not here, so no sandbox is seen starting");
                false
            }
        },
    );
}

/// One look: the watch on sway's windows standing, the windows already open squared with the rules, and the sockets
/// served squared with the sandboxes that run and may draw. Err when sway's watch or Docker's listing failed.
fn look_once(
    paths: &Paths,
    sway: &Path,
    served: &Served,
    watching: &Arc<AtomicBool>,
    wake: &mpsc::Sender<Wake>,
    compositor: &mut wayland::Compositor,
) -> Result<()> {
    if !watching.load(Ordering::SeqCst) {
        served.lock().expect("served").clear();
        watch(paths, sway, served, watching, wake)?;
    }
    let grants = grants(paths);
    // Every look also squares the windows already open with the rules: those from before a (re)subscription, and
    // a sandbox's windows once its owner has stopped letting it draw, or stopped trusting it.
    if let Ok(tree) = ipc::request(sway, ipc::GET_TREE, "") {
        enforce(sway, &tree_rules(&tree, &grants));
    }
    let (seen, inspected) = look().inspect_err(|_| served.lock().expect("served").clear())?;
    let wanted = wanted(&seen, &inspected, &grants);
    let mut served = served.lock().expect("served");
    let current: BTreeMap<String, Sandbox> = served
        .iter()
        .map(|(slug, (sandbox, _))| (slug.clone(), sandbox.clone()))
        .collect();
    let present = current
        .keys()
        .filter(|slug| directory(paths, slug).is_ok_and(|dir| socket_exists(&dir)))
        .cloned()
        .collect();
    let (remove, start) = changes(&wanted, &current, &present);
    for slug in remove {
        served.remove(&slug);
    }
    // A watch that fell since the check above has cleared the map: open nothing until it stands again.
    if watching.load(Ordering::SeqCst) {
        for sandbox in start {
            let result = prepare_directory(paths, &sandbox.slug)
                .and_then(|dir| compositor.listen(&dir, &sandbox));
            match result {
                Ok(listener) => {
                    served.insert(sandbox.slug.clone(), (sandbox, listener));
                }
                Err(err) => {
                    crate::ui::warn(&format!("{} has no screen socket: {}", sandbox.slug, err.0))
                }
            }
        }
    }
    let live: BTreeSet<&String> = served.keys().collect();
    record(
        paths,
        &body(
            None,
            rows(
                &seen,
                &grants,
                &super::devices::grants(paths),
                None,
                |sandbox| {
                    live.contains(&sandbox.slug)
                        && directory(paths, &sandbox.slug).is_ok_and(|dir| socket_exists(&dir))
                },
            ),
        ),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seen(slug: &str, running: bool) -> Seen {
        Seen {
            slug: slug.into(),
            container: crate::sandbox::container_of(slug),
            running,
        }
    }

    fn sandbox(slug: &str, id: &str) -> Sandbox {
        Sandbox {
            slug: slug.into(),
            id: id.into(),
            trusted: false,
        }
    }

    fn slugs(names: &[&str]) -> BTreeSet<String> {
        names.iter().map(|name| name.to_string()).collect()
    }

    /// Grants that name `allowed` as let draw, `trusted` among them as the owner's own apps, and deny nobody.
    fn let_draw(allowed: &[&str], trusted: &[&str]) -> Grants {
        Grants {
            allowed: slugs(allowed),
            trusted: slugs(trusted),
            ..Grants::default()
        }
    }

    fn denying(grants: Grants, denied: &[&str]) -> Grants {
        Grants {
            denied: slugs(denied),
            ..grants
        }
    }

    /// A list nobody could read.
    fn unread() -> Grants {
        grants_in(None)
    }

    fn golden() -> Value {
        serde_json::from_str(include_str!(
            "../../../../_shared/sandbox-contract/golden/intentic-os.json"
        ))
        .expect("the golden file is JSON")
    }

    #[test]
    fn screen_paths_are_per_sandbox_and_never_traverse() {
        let paths = Paths::under(Path::new("/tmp/os"));
        assert_eq!(
            directory(&paths, "work").unwrap(),
            Path::new("/tmp/os/run/user/1000/intentic/screen/work")
        );
        for slug in ["../work", "/work", "work/other", "", "a..b"] {
            assert!(directory(&paths, slug).is_err());
        }
    }

    #[test]
    fn only_a_desktop_release_has_a_screen() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::under(dir.path());
        fs::create_dir_all(paths.release().parent().unwrap()).unwrap();
        for (text, screen) in [
            (r#"{"edition":"desktop"}"#, true),
            (r#"{"edition":"server"}"#, false),
            ("{}", false),
            ("broken", false),
        ] {
            fs::write(paths.release(), text).unwrap();
            assert_eq!(super::super::has_screen(&paths), screen);
        }
    }

    #[test]
    fn every_sandbox_may_draw_unless_denied_and_a_list_that_cannot_be_read_lets_none() {
        assert!(Grants::default().draws("work"));
        assert!(!Grants::default().draws("../escape"));
        for broken in [
            None,
            Some(json!("broken")),
            Some(json!([])),
            Some(json!({"denied": "work"})),
            Some(json!({"allowed": "work"})),
        ] {
            assert!(!grants_in(broken.clone()).draws("work"), "{broken:?}");
        }
        // The file as every ic before the default wrote it: it denied nobody by name, and trusts nobody.
        let older = grants_in(Some(json!({"allowed": ["work", "../escape", 7, "lab"]})));
        assert_eq!(older, let_draw(&["lab", "work"], &[]));
        assert!(older.draws("home"));
        let denied = grants_in(Some(json!({"allowed": ["work"], "denied": ["lab"]})));
        assert!(denied.draws("work") && denied.draws("home") && !denied.draws("lab"));
        // Named both ways, the denial holds.
        assert!(!grants_in(Some(
            json!({"allowed": ["work"], "denied": ["work"], "trusted": ["work"]})
        ))
        .draws("work"));
    }

    #[test]
    fn with_no_file_every_sandbox_draws_and_one_that_is_no_list_holds_them_all() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::under(dir.path());
        assert!(grants(&paths).draws("work"));
        fs::create_dir_all(grants_file(&paths).parent().unwrap()).unwrap();
        fs::write(grants_file(&paths), "{\"denied\": [\"wo").unwrap();
        assert!(!grants(&paths).draws("work"));
        fs::write(grants_file(&paths), "{\"denied\": [\"work\"]}").unwrap();
        assert!(!grants(&paths).draws("work") && grants(&paths).draws("home"));
    }

    #[test]
    fn a_trusted_sandbox_is_one_that_may_draw_and_nothing_else_is_trusted() {
        assert_eq!(
            grants_in(Some(
                json!({"allowed": ["work", "home"], "trusted": ["home"]})
            )),
            let_draw(&["home", "work"], &["home"])
        );
        // Trusted but not allowed is not trusted; a slug that is not one trusts nobody, and a list that is not one is a
        // file that cannot be read.
        assert_eq!(
            grants_in(Some(
                json!({"allowed": ["work"], "trusted": ["home", "../work", 3]})
            )),
            let_draw(&["work"], &[])
        );
        assert_eq!(
            grants_in(Some(json!({"allowed": ["work"], "trusted": "work"}))),
            unread()
        );
        assert_eq!(
            grants_in(Some(json!({"trusted": ["work"]}))),
            Grants::default()
        );
    }

    #[test]
    fn the_file_written_reads_back_and_an_older_ic_lets_draw_those_named() {
        let grants = denying(let_draw(&["home", "work"], &["home"]), &["lab"]);
        let text = grants_text(&grants);
        assert_eq!(
            text,
            "{\"allowed\":[\"home\",\"work\"],\"denied\":[\"lab\"],\"trusted\":[\"home\"]}\n"
        );
        let value: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(grants_in(Some(value.clone())), grants);
        // What an ic from before the tier read: `allowed` alone, the trusted sandbox among them as an ordinary one.
        let older: BTreeSet<String> = value["allowed"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|slug| slug.as_str().map(str::to_string))
            .collect();
        assert_eq!(older, grants.allowed);
    }

    #[test]
    fn allow_deny_and_trust_change_only_their_own_sandbox() {
        let start = let_draw(&["home", "work"], &["home"]);
        assert_eq!(
            granted(start.clone(), "lab", Leave::Trusted),
            let_draw(&["home", "lab", "work"], &["home", "lab"])
        );
        assert_eq!(
            granted(start.clone(), "home", Leave::Ordinary),
            let_draw(&["home", "work"], &[])
        );
        assert_eq!(
            granted(start.clone(), "home", Leave::None),
            denying(let_draw(&["work"], &[]), &["home"])
        );
        assert_eq!(
            granted(
                denying(let_draw(&["work"], &[]), &["home"]),
                "home",
                Leave::Ordinary
            ),
            let_draw(&["home", "work"], &[])
        );
        // A list nobody could read starts again from the owner's word.
        assert_eq!(
            granted(unread(), "work", Leave::None),
            denying(let_draw(&[], &[]), &["work"])
        );
        assert_eq!(granted(start.clone(), "work", Leave::Ordinary), start);
    }

    #[test]
    fn only_a_command_marked_as_an_agents_is_refused_trust() {
        assert!(agent_asked(Some(std::ffi::OsStr::new("1"))));
        assert!(!agent_asked(None));
        assert!(!agent_asked(Some(std::ffi::OsStr::new("0"))));
        assert!(!agent_asked(Some(std::ffi::OsStr::new(""))));
        assert!(OWNER_ONLY.contains("System settings, Windows"));
    }

    #[test]
    fn the_owner_is_told_what_changes_and_when_a_running_sandbox_gets_its_graphics_card() {
        let none = denying(Grants::default(), &["work"]);
        let said = told("work", &none, Leave::Ordinary, true);
        assert_eq!(said.len(), 2);
        assert!(said[0].starts_with("work may show windows"));
        assert!(
            said[1].contains("graphics card once a recreate gives it one (ic sandbox update work)")
        );
        // Stopped, it gets the card when it next starts: its run line is built then.
        assert_eq!(told("work", &none, Leave::Ordinary, false).len(), 1);
        // Already allowed, the card was the run line's business before: not said again.
        let ordinary = let_draw(&["work"], &[]);
        let said = told("work", &ordinary, Leave::Trusted, true);
        assert!(said[0].contains("act as your own apps") && said[0].contains("Ctrl+Alt+Delete"));
        assert!(said[1].contains("keep the frame until the app showing them is started again"));
        assert_eq!(said.len(), 2);
        let trusted = let_draw(&["work"], &["work"]);
        let said = told("work", &trusted, Leave::Ordinary, true);
        assert!(said[1].contains("close; opened again, they wear the frame"));
        assert_eq!(
            told("work", &trusted, Leave::None, false),
            vec!["work may no longer show windows on this computer's screen; any it has open are closed."]
        );
    }

    #[test]
    fn only_running_inspected_containers_outside_kata_that_may_draw_get_sockets() {
        let seen = [
            seen("work", true),
            seen("held", false),
            seen("vm", true),
            seen("missing", true),
            seen("../escape", true),
            seen("unasked", true),
        ];
        let inspected = "/intentic-sandbox-work\tid1\trunc\n/intentic-sandbox-held\tid2\trunc\n/intentic-sandbox-vm\tid3\tkata\n/intentic-sandbox-unasked\tid4\trunc\n";
        assert_eq!(
            wanted(&seen, inspected, &denying(Grants::default(), &["unasked"])),
            BTreeMap::from([("work".into(), sandbox("work", "id1"))])
        );
        // Asked of nobody, every one that can take a socket gets one.
        assert_eq!(wanted(&seen, inspected, &Grants::default()).len(), 2);
        assert!(wanted(&seen, inspected, &unread()).is_empty());
        // A trusted sandbox's socket carries its tier.
        assert_eq!(
            wanted(
                &seen,
                inspected,
                &let_draw(&["work", "unasked"], &["unasked"])
            ),
            BTreeMap::from([
                ("work".into(), sandbox("work", "id1")),
                (
                    "unasked".into(),
                    Sandbox {
                        trusted: true,
                        ..sandbox("unasked", "id4")
                    }
                ),
            ])
        );
    }

    #[test]
    fn a_change_of_tier_registers_the_socket_again() {
        let ordinary = BTreeMap::from([("work".into(), sandbox("work", "id"))]);
        let trusted = BTreeMap::from([(
            "work".into(),
            Sandbox {
                trusted: true,
                ..sandbox("work", "id")
            },
        )]);
        let present = BTreeSet::from(["work".to_string()]);
        assert_eq!(
            changes(&trusted, &ordinary, &present),
            (vec!["work".into()], vec![trusted["work"].clone()])
        );
        assert_eq!(
            changes(&ordinary, &trusted, &present),
            (vec!["work".into()], vec![ordinary["work"].clone()])
        );
    }

    #[test]
    fn a_trusted_listener_is_registered_under_its_own_engine() {
        assert_eq!(engine_for(false), "dev.intentic.sandbox");
        assert_eq!(engine_for(true), "dev.intentic.trusted-sandbox");
    }

    /// The service's engines and sway's rules are one decision in two files: the rules must match exactly these.
    #[test]
    fn the_sway_rules_match_each_engine_and_the_attention_key_cannot_be_held() {
        let rules =
            include_str!("../../../os/image/desktop/usr/lib/os/desktop/sandbox-windows.conf");
        let pattern =
            |engine: &str| format!("[sandbox_engine=\"^{}$\"]", engine.replace('.', "\\."));
        let ordinary = pattern(ENGINE);
        let trusted = pattern(TRUSTED_ENGINE);
        // Today's rules for an ordinary sandbox, unchanged: amber title, tiled, no keyboard as it opens.
        assert!(rules.contains(&format!(
            "for_window {ordinary} title_format \"<b>%sandbox_app_id</b> · %title\", border normal 3\n"
        )));
        assert!(rules.contains(&format!("no_focus {ordinary}\n")));
        // A trusted one: a hairline, and the keyboard as it opens (no no_focus).
        assert!(rules.contains(&format!("for_window {trusted} border pixel 1\n")));
        assert!(!rules.contains(&format!("no_focus {trusted}")));
        // Ctrl+Alt+Delete works while a window holds the keyboard shortcuts and on the lock screen, and leaves fullscreen
        // for both tiers.
        let key = rules
            .lines()
            .find(|line| line.starts_with("bindsym") && line.contains("Ctrl+Mod1+Delete"))
            .expect("the attention key is bound");
        assert!(
            key.contains("--inhibited") && key.contains("--locked"),
            "{key}"
        );
        assert!(key.contains("nop intentic-attention"), "{key}");
        assert!(key.contains("[sandbox_engine=\"^dev\\.intentic\\.(sandbox|trusted-sandbox)$\"] fullscreen disable"), "{key}");
    }

    #[test]
    fn the_run_policy_and_the_service_agree_on_which_runtimes_take_a_socket() {
        for runtime in ["runc", "crun", "runsc", "io.containerd.runc.v2", ""] {
            assert!(shares_sockets(runtime), "{runtime}");
        }
        for runtime in ["kata", "kata-qemu", "kata-fc"] {
            assert!(!shares_sockets(runtime), "{runtime}");
        }
    }

    #[test]
    fn diff_stops_removed_and_replaced_instances_and_repairs_vanished_sockets() {
        let old = BTreeMap::from([
            ("work".into(), sandbox("work", "old")),
            ("stopped".into(), sandbox("stopped", "id")),
            ("lost".into(), sandbox("lost", "id")),
        ]);
        let wanted = BTreeMap::from([
            ("work".into(), sandbox("work", "new")),
            ("lost".into(), sandbox("lost", "id")),
            ("fresh".into(), sandbox("fresh", "id")),
        ]);
        assert_eq!(
            changes(
                &wanted,
                &old,
                &BTreeSet::from(["work".into(), "stopped".into()])
            ),
            (
                vec!["lost".into(), "stopped".into(), "work".into()],
                vec![
                    sandbox("fresh", "id"),
                    sandbox("lost", "id"),
                    sandbox("work", "new")
                ]
            )
        );
        assert_eq!(
            changes(&wanted, &wanted, &wanted.keys().cloned().collect()),
            (vec![], vec![])
        );
    }

    #[test]
    fn sandbox_windows_never_stay_fullscreen_and_close_once_their_sandbox_may_not_draw() {
        let allowed = denying(Grants::default(), &["other"]);
        let window = |extra: Value| {
            let mut window = json!({"id": 42, "sandbox_engine": ENGINE, "sandbox_app_id": "work", "fullscreen_mode": 0, "app_id": "anything"});
            for (key, value) in extra.as_object().unwrap() {
                window[key] = value.clone();
            }
            window
        };
        assert_eq!(
            window_rules(&window(json!({})), &allowed),
            Vec::<String>::new()
        );
        assert_eq!(
            window_rules(&window(json!({"fullscreen_mode": 1})), &allowed),
            vec!["[con_id=42] fullscreen disable"]
        );
        assert_eq!(
            window_rules(&window(json!({"fullscreen_mode": 2})), &allowed),
            vec!["[con_id=42] fullscreen disable"]
        );
        // A sandbox that may not draw, or no longer: closed, fullscreen or not.
        assert_eq!(
            window_rules(
                &window(json!({"sandbox_app_id": "other", "fullscreen_mode": 1})),
                &allowed
            ),
            vec!["[con_id=42] kill"]
        );
        assert_eq!(
            window_rules(&window(json!({"sandbox_app_id": null})), &allowed),
            vec!["[con_id=42] kill"]
        );
        // The window's own app id says nothing: only what sway attests counts.
        assert_eq!(
            window_rules(
                &window(json!({"sandbox_app_id": "other", "app_id": "work"})),
                &allowed
            ),
            vec!["[con_id=42] kill"]
        );
        // Not a sandbox's window (the app, its link card): never touched, even fullscreen.
        for other in [
            json!({"sandbox_engine": null}),
            json!({"sandbox_engine": "org.flatpak"}),
        ] {
            let mut foreign = window(json!({"fullscreen_mode": 1}));
            foreign["sandbox_engine"] = other["sandbox_engine"].clone();
            assert_eq!(window_rules(&foreign, &allowed), Vec::<String>::new());
        }
        assert_eq!(
            window_rules(&window(json!({"id": null})), &allowed),
            Vec::<String>::new()
        );
    }

    #[test]
    fn a_trusted_sandboxs_windows_may_stay_fullscreen_until_its_trust_is_withdrawn() {
        let window = |engine: &str, slug: &str, fullscreen: u64| json!({"id": 42, "sandbox_engine": engine, "sandbox_app_id": slug, "fullscreen_mode": fullscreen, "app_id": "browser"});
        let trusted = let_draw(&["home", "work"], &["home"]);
        for fullscreen in [0, 1, 2] {
            assert_eq!(
                window_rules(&window(TRUSTED_ENGINE, "home", fullscreen), &trusted),
                Vec::<String>::new()
            );
        }
        // Trust withdrawn, still allowed: its trusted connection's windows close; it draws again through the ordinary one.
        let ordinary = let_draw(&["home", "work"], &[]);
        assert_eq!(
            window_rules(&window(TRUSTED_ENGINE, "home", 0), &ordinary),
            vec!["[con_id=42] kill"]
        );
        assert_eq!(
            window_rules(&window(TRUSTED_ENGINE, "home", 1), &Grants::default()),
            vec!["[con_id=42] kill"]
        );
        // The trusted engine never covers another sandbox: work is allowed but not trusted.
        assert_eq!(
            window_rules(&window(TRUSTED_ENGINE, "work", 1), &trusted),
            vec!["[con_id=42] kill"]
        );
        // A window from before the trust, on the ordinary engine, keeps the ordinary rules.
        assert_eq!(
            window_rules(&window(ENGINE, "home", 1), &trusted),
            vec!["[con_id=42] fullscreen disable"]
        );
        // A trusted sandbox's tier is what sway attests, never what its window calls itself.
        let mut claims = window(ENGINE, "work", 1);
        claims["app_id"] = json!(TRUSTED_ENGINE);
        claims["title"] = json!("home");
        assert_eq!(
            window_rules(&claims, &trusted),
            vec!["[con_id=42] fullscreen disable"]
        );
    }

    #[test]
    fn the_whole_tree_is_squared_with_the_rules_tiled_and_floating() {
        let tree = json!({"type":"root","nodes":[{"type":"workspace",
            "nodes":[{"type":"con","id":2,"pid":1,"sandbox_engine":ENGINE,"sandbox_app_id":"work","fullscreen_mode":1},
                     {"type":"con","id":3,"pid":1,"app_id":"intentic","fullscreen_mode":0}],
            "floating_nodes":[{"type":"floating_con","id":4,"pid":2,"sandbox_engine":ENGINE,"sandbox_app_id":"gone","fullscreen_mode":0}]}]});
        assert_eq!(
            tree_rules(&tree, &denying(Grants::default(), &["gone"])),
            vec!["[con_id=2] fullscreen disable", "[con_id=4] kill"]
        );
    }

    #[test]
    fn every_sandbox_is_listed_with_whether_it_may_draw_is_trusted_its_devices_and_a_socket() {
        let seen = [seen("work", true), seen("lab", true), seen("held", false)];
        let grants = denying(let_draw(&["work"], &["work"]), &["lab"]);
        let devices = super::super::devices::Grants {
            controllers: slugs(&["work"]),
            kvm: slugs(&["lab"]),
        };
        let value = body(None, rows(&seen, &grants, &devices, None, |_| true));
        assert_eq!(
            value,
            json!({"available": true, "reason": null, "sandboxes": [
                {"slug": "work", "allowed": true, "trusted": true, "controllers": true, "kvm": false, "socket": true},
                {"slug": "lab", "allowed": false, "trusted": false, "controllers": false, "kvm": true, "socket": false},
                {"slug": "held", "allowed": true, "trusted": false, "controllers": false, "kvm": false, "socket": false},
            ]})
        );
        // The contract's examples are exactly what this prints (the TypeScript callers parse the same file).
        let examples = golden()["screenStatus"].as_array().unwrap().clone();
        assert!(examples.contains(&value));
        assert_eq!(
            body(Some(NOT_RUNNING), Vec::new()),
            json!({"available": false, "reason": NOT_RUNNING, "sandboxes": []})
        );
    }

    #[test]
    fn the_status_carries_the_screens_graphics_memory_and_each_drawing_sandboxs_cap_as_the_contract_has_it(
    ) {
        use super::super::devices::gpu_memory;
        let sandboxes = [seen("work", true), seen("lab", true), seen("held", false)];
        let grants = denying(let_draw(&["work"], &["work"]), &["lab"]);
        let devices = super::super::devices::Grants {
            controllers: slugs(&["work"]),
            kvm: slugs(&["lab"]),
        };
        let region = "drm/0000:03:00.0/vram";
        let top = json!({"available": true, "reason": null, "regions": [
            {"region": region, "capacity": 8u64 << 30, "reserve": 1u64 << 30, "used": 402653184}
        ]});
        let capped = BTreeMap::from([(
            "work".to_string(),
            json!([{"region": region, "max": 7u64 << 30, "used": 1u64 << 30}]),
        )]);
        let value = with_gpu_memory(
            body(
                None,
                rows(&sandboxes, &grants, &devices, Some("held"), |_| true),
            ),
            top,
            &capped,
        );
        let examples = golden()["screenStatus"].as_array().unwrap().clone();
        assert!(examples.contains(&value), "{value}");
        assert_eq!(
            memory_lines(&value),
            vec![
                format!("Graphics memory kept for the screen: 1.0 GiB of 8.0 GiB ({region}), 384 MiB in use there now; a sandbox that draws may hold 7.0 GiB of it."),
                format!("work holds 1.0 GiB of graphics memory ({region}), at most 7.0 GiB."),
            ]
        );
        // A machine whose card reports nothing says so, and no row carries a cap.
        let none = with_gpu_memory(
            body(
                None,
                rows(
                    &[seen("work", true)],
                    &let_draw(&["work"], &[]),
                    &Default::default(),
                    None,
                    |_| true,
                ),
            ),
            json!({"available": false, "reason": gpu_memory::NO_REGION, "regions": []}),
            &BTreeMap::new(),
        );
        assert!(examples.contains(&none), "{none}");
        assert_eq!(memory_lines(&none), vec![gpu_memory::NO_REGION.to_string()]);
    }

    #[test]
    fn a_stale_status_file_without_the_service_lock_is_not_available() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::under(dir.path());
        fs::create_dir_all(root(&paths)).unwrap();
        let file = File::create(root(&paths).join("serve.lock")).unwrap();
        assert!(!serving(&paths));
        file.try_lock().unwrap();
        assert!(serving(&paths));
        drop(file);
        assert!(!serving(&paths));
    }
}
