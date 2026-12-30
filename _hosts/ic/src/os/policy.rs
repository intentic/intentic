#[cfg(target_os = "linux")]
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::Duration;

use serde_json::{json, Value};

use super::Paths;

/* THE HOST POLICY, AND HOW A SANDBOX CONTAINER RUNS ON INTENTIC OS.

`/usr/lib/intentic-os/os.json` ships the defaults and `/etc/intentic/os.json` holds the owner's own values, which win
key by key: `{ "isolation": "auto", "pairOnLan": false, "updates": "stage", "ownSandbox": true, "screenLock": true }`. A file that is missing
or unreadable counts as saying nothing, so a machine with neither runs on the defaults.

`isolation` is why this file exists. A sandbox started privileged (the Docker capability) holds the host's root under
runc: a `--privileged` container can mount the host's disks and load kernel modules. In a Kata microVM it gets a kernel
of its own, and the privilege stops at the VM's edge. `container` keeps runc, `vm` puts every sandbox container in a
microVM, and `auto` puts the privileged ones there. The image owns its run line (contract.rs); all ic does is add
`--runtime=kata` right after `run`, at each place it executes a sandbox's run line (connect, every recreate, the
runner), and never on the tunnel sidecar. A run line a microVM cannot honour (the host's network, PID or IPC namespace,
the Docker socket, a GPU), or a dockerd without the `kata` runtime, is refused before Docker can start it. The
decision is a pure function of the line, the policy and whether dockerd has the runtime, so every branch is a test.

`trusted` in the owner's file names the sandboxes that `auto` and `vm` leave on this machine's own kernel (`ic os trust
<slug>`): a virtual machine cannot share the graphics card, the screen or the memory at full speed. An image's defaults
cannot name one.

NO SANDBOX HAS THIS MACHINE'S KERNEL AND DOCKER OF ITS OWN: a privileged container under runc is root on the machine. One
that stays on this kernel is started without the privilege and is told so ([`WITHHELD_ENV`]). */

/// How sandbox containers run.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Isolation {
    /// A microVM for a sandbox started privileged, runc for the rest.
    Auto,
    /// A microVM for every sandbox container.
    Vm,
    /// runc for every sandbox container.
    Container,
}

impl Isolation {
    /// The policy file's word for it.
    pub fn word(self) -> &'static str {
        match self {
            Isolation::Auto => "auto",
            Isolation::Vm => "vm",
            Isolation::Container => "container",
        }
    }

    fn from_word(word: &str) -> Option<Isolation> {
        match word {
            "auto" => Some(Isolation::Auto),
            "vm" => Some(Isolation::Vm),
            "container" => Some(Isolation::Container),
            _ => None,
        }
    }
}

/// What the system's daily update does.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Updates {
    /// Download a newer image and stage it for the next boot; a reboot into it waits for an approval.
    Stage,
    /// Check nothing.
    Off,
}

impl Updates {
    pub fn word(self) -> &'static str {
        match self {
            Updates::Stage => "stage",
            Updates::Off => "off",
        }
    }
}

/// The host policy, both files laid over the defaults.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Policy {
    pub isolation: Isolation,
    /// Whether first-boot pairing serves its page on the local network.
    pub pair_on_lan: bool,
    pub updates: Updates,
    /// Whether the first to sign in at this machine gets a sandbox on it (own_sandbox.rs).
    pub own_sandbox: bool,
    /// Whether whoever sits at the screen is asked for a PIN (lock.rs).
    pub screen_lock: bool,
}

impl Default for Policy {
    fn default() -> Policy {
        Policy {
            isolation: Isolation::Auto,
            pair_on_lan: false,
            updates: Updates::Stage,
            own_sandbox: true,
            screen_lock: true,
        }
    }
}

/// The defaults with each layer laid over them in order, key by key, and a sentence for every value that was not
/// understood. An isolation word nobody knows is `auto`, said, rather than whatever the layer under it said: a typo in
/// the owner's file must not quietly keep a looser setting. Pure.
pub fn merged(layers: &[(String, Value)]) -> (Policy, Vec<String>) {
    let mut policy = Policy::default();
    let mut said = Vec::new();
    for (name, layer) in layers {
        let Some(layer) = layer.as_object() else {
            said.push(format!(
                "{name} is not a JSON object; its settings were ignored."
            ));
            continue;
        };
        if let Some(value) = layer.get("isolation") {
            policy.isolation = match value.as_str().and_then(Isolation::from_word) {
                Some(isolation) => isolation,
                None => {
                    said.push(format!(
                        "{name}: isolation {value} is not one of auto, vm or container; using auto."
                    ));
                    Isolation::Auto
                }
            };
        }
        for (key, held) in [
            ("pairOnLan", &mut policy.pair_on_lan),
            ("ownSandbox", &mut policy.own_sandbox),
            ("screenLock", &mut policy.screen_lock),
        ] {
            let Some(value) = layer.get(key) else {
                continue;
            };
            match value.as_bool() {
                Some(on) => *held = on,
                None => said.push(format!(
                    "{name}: {key} {value} is not true or false; kept {held}."
                )),
            }
        }
        if let Some(value) = layer.get("updates") {
            match value.as_str() {
                Some("stage") => policy.updates = Updates::Stage,
                Some("off") => policy.updates = Updates::Off,
                _ => said.push(format!(
                    "{name}: updates {value} is not stage or off; kept {}.",
                    policy.updates.word()
                )),
            }
        }
    }
    (policy, said)
}

/// Both files as they are on this machine, merged, with what was not understood. A missing file says nothing; one
/// that is there and is not JSON is said and skipped.
pub fn read(paths: &Paths) -> (Policy, Vec<String>) {
    let mut layers = Vec::new();
    let mut said = Vec::new();
    for path in [paths.policy_defaults(), paths.policy_owner()] {
        let Ok(text) = std::fs::read_to_string(&path) else {
            continue;
        };
        match serde_json::from_str::<Value>(&text) {
            Ok(value) => layers.push((path.display().to_string(), value)),
            Err(err) => said.push(format!(
                "{} is not JSON ({err}); its settings were ignored.",
                path.display()
            )),
        }
    }
    let (policy, mut more) = merged(&layers);
    said.append(&mut more);
    (policy, said)
}

/// (2026-10-27) The machine's egress baseline on Intentic OS: the `egress` key of both files, laid over each other in
/// the same order as the rest of the policy (sandbox/egress/policy.rs `baseline_over` reads each). None on a machine
/// that is not Intentic OS, whose baseline is ic's own `~/.intentic/egress.json` instead.
pub fn egress(paths: &Paths) -> Option<(crate::sandbox::egress::policy::Baseline, Vec<String>)> {
    if !paths.release().exists() {
        return None;
    }
    let mut baseline = crate::sandbox::egress::policy::Baseline::default();
    let mut said = Vec::new();
    for path in [paths.policy_defaults(), paths.policy_owner()] {
        let Ok(text) = std::fs::read_to_string(&path) else {
            continue;
        };
        let name = path.display().to_string();
        match serde_json::from_str::<Value>(&text) {
            Ok(value) => {
                if let Some(layer) = value.get("egress") {
                    let (next, mut more) =
                        crate::sandbox::egress::policy::baseline_over(baseline, &name, layer);
                    baseline = next;
                    said.append(&mut more);
                }
            }
            // The isolation reading says this file is not JSON; a fence that cannot read the machine's word is the
            // tightest one rather than none.
            Err(_) => {
                baseline.minimum = crate::sandbox::egress::policy::Profile::InternetOnly;
                said.push(format!(
                    "{name} is not JSON; egress is held at internet-only until it reads."
                ));
            }
        }
    }
    Some((baseline, said))
}

/// This machine's policy, read once per run, its warnings said once.
pub fn current() -> Policy {
    static READ: OnceLock<Policy> = OnceLock::new();
    *READ.get_or_init(|| {
        let (policy, said) = read(&Paths::here());
        for sentence in said {
            crate::ui::warn(&sentence);
        }
        policy
    })
}

/// The sandboxes the owner's file trusts with this machine's own kernel. A file that does not read trusts none.
fn trusted(paths: &Paths) -> Vec<String> {
    super::read_json(&paths.policy_owner())
        .and_then(|owner| {
            Some(
                owner["trusted"]
                    .as_array()?
                    .iter()
                    .filter_map(|slug| slug.as_str().map(str::to_string))
                    .collect(),
            )
        })
        .unwrap_or_default()
}

/// The owner's file with this sandbox trusted, or no longer; every other key as it was. Pure.
#[cfg_attr(not(unix), allow(dead_code))] // called by the unix-only `trust`
pub fn with_trust(owner: Value, slug: &str, on: bool) -> Value {
    let mut owner = if owner.is_object() { owner } else { json!({}) };
    let mut slugs: Vec<Value> = owner["trusted"].as_array().cloned().unwrap_or_default();
    slugs.retain(|known| known != slug);
    if on {
        slugs.push(json!(slug));
    }
    owner["trusted"] = Value::Array(slugs);
    owner
}

/// `ic os trust <slug> [--off]`.
#[cfg(unix)]
pub fn trust(slug: &str, on: bool) -> crate::util::Result<()> {
    #[cfg(target_os = "linux")]
    if on && super::screen::from_an_agent() {
        crate::util::bail!("Only the owner, at this machine, can trust a sandbox with it.");
    }
    if !crate::sandbox::is_slug(slug) {
        crate::util::bail!("{slug:?} is not a sandbox slug.");
    }
    keep_trust(&Paths::here(), slug, on)?;
    crate::ui::done(&if on {
        format!("{slug} runs on this machine's own kernel, without a Docker of its own, once it is made again: ic sandbox rebuild {slug}")
    } else {
        format!("Once it is made again, {slug} runs in a virtual machine if it has its own Docker: ic sandbox rebuild {slug}")
    });
    Ok(())
}

/// Writes it down, which is all [`trust`] and a sandbox of the machine's own need (own_sandbox.rs).
#[cfg(unix)]
pub(super) fn keep_trust(paths: &Paths, slug: &str, on: bool) -> crate::util::Result<()> {
    let file = paths.policy_owner();
    let owner = match std::fs::read_to_string(&file) {
        Ok(text) => serde_json::from_str(&text).map_err(|err| {
            crate::util::Fail(format!(
                "{} is not JSON ({err}); it was left as it is.",
                file.display()
            ))
        })?,
        Err(_) => json!({}),
    };
    super::write_atomic(
        &file,
        format!("{}\n", with_trust(owner, slug, on)).as_bytes(),
    )
}

/// Why a line that needs a microVM is not started when dockerd did not answer.
const UNSAID: &str = "Docker did not say whether it has the runtime for one";

/// How long dockerd may take to list its runtimes.
const RUNTIMES_LIMIT: Duration = Duration::from_secs(10);

/// Whether `docker info --format '{{json .Runtimes}}'` names a runtime called `kata`. Pure.
pub fn has_kata(runtimes: &str) -> bool {
    serde_json::from_str::<Value>(runtimes.trim())
        .ok()
        .and_then(|runtimes| runtimes.as_object().map(|map| map.contains_key("kata")))
        .unwrap_or(false)
}

/// Whether dockerd has the `kata` runtime, asked once per run. None where it did not say, which is no word that it has none.
pub fn kata_available() -> Option<bool> {
    static ASKED: OnceLock<bool> = OnceLock::new();
    if let Some(known) = ASKED.get() {
        return Some(*known);
    }
    let there =
        crate::docker::capture_bounded(&["info", "--format", "{{json .Runtimes}}"], RUNTIMES_LIMIT)
            .ok()
            .filter(|ran| !ran.timed_out && ran.code == Some(0))
            .map(|ran| has_kata(&ran.stdout))?;
    Some(*ASKED.get_or_init(|| there))
}

/// Which runtime a sandbox's run line gets.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Decision {
    /// runc, as the line stands: the policy does not ask for a microVM.
    Runc,
    /// A Kata microVM: `--runtime=kata` goes in after `run`.
    Kata,
    /// The requested microVM cannot be provided.
    Refuse(String),
}

/// The runtime for one run line under `policy`. Pure.
pub fn vm_runtime(argv: &[String], policy: &Policy, kata_available: bool) -> Decision {
    let line = read_line(argv);
    let wanted = match policy.isolation {
        Isolation::Container => false,
        Isolation::Vm => true,
        Isolation::Auto => line.privileged || line.requires_vm,
    };
    if !wanted {
        return Decision::Runc;
    }
    if !kata_available {
        return Decision::Refuse("dockerd has no kata runtime".to_string());
    }
    match line.blockers.into_iter().next() {
        Some(why) => Decision::Refuse(why),
        None => Decision::Kata,
    }
}

/// The run line with `--runtime=kata` right after its leading `run`; any other line as it is. Pure.
pub fn with_kata(argv: &[String]) -> Vec<String> {
    crate::sandbox::labels::into_run(argv, &["--runtime=kata".to_string()])
}

/// A sandbox's run line under the host's runtime and desktop policies. Off Intentic OS nothing changes. What runtime
/// was decided is said once a run; the desktop socket, and with it the GPU and a browser-sized /dev/shm, is given only
/// where it can cross the container boundary.
pub fn sandbox_run(argv: Vec<String>) -> crate::util::Result<Vec<String>> {
    if !super::on_intentic_os() {
        return Ok(argv);
    }
    let policy = current();
    // Container isolation needs no Docker runtime probe, but still gets the desktop policy below.
    let kata = if policy.isolation == Isolation::Container {
        Some(false)
    } else {
        kata_available()
    };
    static SAID: AtomicBool = AtomicBool::new(false);
    let first = !SAID.swap(true, Ordering::SeqCst);
    #[cfg(target_os = "linux")]
    let own_kernel = policy.isolation != Isolation::Container
        && !read_line(&argv).requires_vm
        && screen_slug(&argv).is_some_and(|slug| trusted(&Paths::here()).contains(&slug));
    #[cfg(not(target_os = "linux"))]
    let own_kernel = false;
    let decision = if own_kernel {
        if first {
            crate::ui::note(
                "this sandbox is trusted with this machine's own kernel (ic os trust).",
            );
        }
        Decision::Runc
    } else {
        vm_runtime(&argv, &policy, kata.unwrap_or(false))
    };
    let argv = match decision {
        Decision::Runc if own_kernel => argv,
        // The daemon needs mount namespaces, but routine sandboxes do not need to trace other processes.
        Decision::Runc if policy.isolation == Isolation::Auto => without_ptrace(argv),
        Decision::Runc => argv,
        Decision::Kata => {
            if first {
                crate::ui::note(&format!(
                    "this sandbox runs in a Kata microVM (isolation: {}).",
                    policy.isolation.word()
                ));
            }
            with_kata(&argv)
        }
        Decision::Refuse(why) => {
            let why = if kata.is_none() {
                UNSAID.to_string()
            } else {
                why
            };
            crate::util::bail!(
                "This sandbox requires a Kata microVM (isolation: {}), but {why}. Refusing to start it as a host container.",
                policy.isolation.word()
            );
        }
    };
    let vm = options(&argv)
        .iter()
        .any(|(name, value)| name == "runtime" && value.as_deref() == Some("kata"));
    let argv = if vm {
        argv
    } else {
        if first && read_line(&argv).privileged {
            let instead = if own_kernel {
                "ic os trust <sandbox> --off".to_string()
            } else {
                format!(
                    "\"isolation\": \"auto\" in {}",
                    Paths::here().policy_owner().display()
                )
            };
            crate::ui::warn(&format!(
                "this sandbox runs without its own Docker: with this machine's kernel as well, Docker would be the whole machine. To have Docker in it instead, in a virtual machine and without this machine's screen and graphics card: {instead}"
            ));
        }
        on_this_kernel(argv)
    };
    #[cfg(target_os = "linux")]
    let argv = screen_mount(argv, &Paths::here());
    #[cfg(target_os = "linux")]
    let argv = device_mount(argv, &Paths::here());
    Ok(argv)
}

/// Tells a sandbox that its Docker was left out here, and why: it reads this in its environment, and its Docker entry
/// says it (`capabilities/handlers/docker.handler.ts`).
pub const WITHHELD_ENV: &str = "SANDBOX_DOCKER=own-kernel";

/// The line of a sandbox that stays on this machine's kernel: never privileged there. Pure.
fn on_this_kernel(argv: Vec<String>) -> Vec<String> {
    if !read_line(&argv).privileged {
        return argv;
    }
    crate::sandbox::labels::into_run(
        &without_privileged(argv),
        &["-e".to_string(), WITHHELD_ENV.to_string()],
    )
}

/// The sandbox's host-stamped label supplies its identity, including runners. Values inside environment flags and
/// the image's own arguments are not options. Pure; shared with the screen mount tests.
#[cfg(target_os = "linux")]
fn screen_slug(argv: &[String]) -> Option<String> {
    if argv.first().is_none_or(|first| first != "run") {
        return None;
    }
    options(argv).iter().find_map(|(name, value)| {
        let slug = (name == "label")
            .then_some(value.as_deref())??
            .strip_prefix("dev.intentic.sandbox=")?;
        crate::sandbox::is_slug(slug).then(|| slug.to_string())
    })
}

/// The sandbox's screen folder, as its run line mounts it: read-only, so the sandbox can reach a socket the screen
/// service puts there and never write into the session's runtime folder (connecting to a socket is no write to the
/// mount). Pure.
#[cfg(target_os = "linux")]
fn screen_volume(directory: &Path) -> [String; 2] {
    [
        "-v".to_string(),
        format!("{}:/run/intentic/screen:ro", directory.display()),
    ]
}

/* (2026-12-06) WHAT A SANDBOX THAT MAY DRAW NEEDS TO DRAW AT NATIVE SPEED. Measured on z440 (Debian 13, Quadro P2000 on
nouveau, headless sway 1.10, GLES2 renderer, 1920x1080@60), Chromium on Wayland animating 2,500 canvas particles: the
Wayland round trip costs the same 13-15 µs in the compositor's own container and across the sandbox boundary, but a
container wired as sandboxes were (no devices, Docker's 64 MB /dev/shm) drew p95/p99 frames of 19-21/22-23 ms against
16.7/16.8 ms natively, with 16-25 frames over 20 ms in 8 s, handled a key 4.6 ms after it was sent (p95 16 ms) against
0.6-1.5 ms, and had no WebGL at all ("Failed to find drm render node path"). With the render node and a 1 GiB /dev/shm
it was native again: 16.4/16.8-17.5 ms, 0-2 frames over 20 ms, keys at 0.7 ms, WebGL on Mesa.

So the line that carries the screen folder of a sandbox its owner lets draw also carries the machine's DRM render nodes (`/dev/dri/renderD*`, which
draw and compute but cannot set display modes; the primary `card*` nodes can, and never go in), the group that owns
them, and a /dev/shm sized from the sandbox's own memory cap. The node keeps the host's mode and group inside:
`--group-add` covers a machine where they are 0660, for every process that keeps the container's groups. Container root opens them either way, and a
whole-workspace jail's user is root outside its user namespace, so it opens them as their owner. Kata gets none of this,
as it gets no socket. NVIDIA's proprietary driver has no Mesa render path and is not handled here.

With them comes /dev/ntsync where the machine has it: what plain Wine and Proton keep Windows' events, mutexes and
semaphores in. An open of it makes sync objects of its own and reaches nothing else, which is why the kernel makes it
0666, so it asks nothing of the owner that the GPU does not. */

/// Whether a `/dev/dri` entry is a render node (`renderD128`), never a primary node (`card0`). Pure.
#[cfg(target_os = "linux")]
fn is_render_node(name: &str) -> bool {
    name.strip_prefix("renderD").is_some_and(|number| {
        !number.is_empty() && number.bytes().all(|byte| byte.is_ascii_digit())
    })
}

/// A render node of this machine: its name under `/dev/dri` and the group that owns it.
#[cfg(target_os = "linux")]
#[derive(Clone, Debug, PartialEq, Eq)]
struct RenderNode {
    name: String,
    gid: u32,
}

/// The machine's render nodes, character devices only, in name order.
#[cfg(target_os = "linux")]
fn render_nodes(paths: &Paths) -> Vec<RenderNode> {
    use std::os::unix::fs::{FileTypeExt, MetadataExt};
    let directory = paths.at("/dev/dri");
    let Ok(entries) = std::fs::read_dir(&directory) else {
        return Vec::new();
    };
    let mut nodes: Vec<RenderNode> = entries
        .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
        .filter(|name| is_render_node(name))
        .filter_map(|name| {
            let metadata = std::fs::metadata(directory.join(&name)).ok()?;
            metadata.file_type().is_char_device().then(|| RenderNode {
                gid: metadata.gid(),
                name,
            })
        })
        .collect();
    nodes.sort_by(|a, b| a.name.cmp(&b.name));
    nodes
}

/// Bytes in a memory size as `docker run` takes one (`12g`, `12288m`, `12GB`, plain bytes). Pure.
#[cfg(target_os = "linux")]
fn bytes_of(size: &str) -> Option<u64> {
    let size = size.trim().to_ascii_lowercase();
    let size = size.strip_suffix('b').unwrap_or(&size);
    let split = size
        .find(|letter: char| !letter.is_ascii_digit())
        .unwrap_or(size.len());
    let (digits, unit) = size.split_at(split);
    let shift = match unit {
        "" => 0,
        "k" => 10,
        "m" => 20,
        "g" => 30,
        "t" => 40,
        _ => return None,
    };
    digits.parse::<u64>().ok()?.checked_mul(1 << shift)
}

#[cfg(target_os = "linux")]
const GIB: u64 = 1 << 30;

/// The /dev/shm a sandbox that may draw gets, in MiB: half its memory cap, as Linux gives half of a computer's memory, 2
/// to 4 GiB, and 2 GiB when the line has no cap it can read. shm pages count toward the sandbox's cgroup, so the size is
/// a ceiling inside the cap, never memory on top of it. Measured on z440 on 2026-12-23: Discord, its files cached, loads
/// them all at once through up to 1.1 GiB of it. With 1 GiB two failed (ERR_INSUFFICIENT_RESOURCES) and it stayed at
/// "Starting..." 8 times of 8; with 1.5 GiB and more it opened 12 times of 12. None when the line already sizes /dev/shm
/// itself. Pure.
#[cfg(target_os = "linux")]
fn shm_size(argv: &[String]) -> Option<String> {
    let given = options(argv);
    if given.iter().any(|(name, _)| name == "shm-size") {
        return None;
    }
    let cap = given
        .iter()
        .rev()
        .find(|(name, _)| name == "memory")
        .and_then(|(_, value)| bytes_of(value.as_deref()?));
    let size = cap.map_or(2 * GIB, |cap| (cap / 2).clamp(2 * GIB, 4 * GIB));
    Some(format!("{}m", size >> 20))
}

/// What this machine has to draw with: its render nodes, and /dev/ntsync's group when there is one.
#[cfg(target_os = "linux")]
#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct Hardware {
    nodes: Vec<RenderNode>,
    ntsync: Option<u32>,
}

/// The devices a sandbox's line gets: the machine's, unless its owner denied it the screen. The GPU is kernel driver
/// surface a sandbox needs only to draw with, so one that may not draw does not get it. Pure but for `machine`.
#[cfg(target_os = "linux")]
fn devices_for(
    slug: &str,
    grants: &super::screen::Grants,
    machine: impl FnOnce() -> Hardware,
) -> Hardware {
    if grants.draws(slug) {
        machine()
    } else {
        Hardware::default()
    }
}

/// Everything the screen folder brings to a runc line, put in right after `run`: the folder read-only, each render
/// node and /dev/ntsync, the groups that own them (root's needs no adding), and /dev/shm. Pure.
#[cfg(target_os = "linux")]
fn screen_line(argv: &[String], directory: &Path, machine: &Hardware) -> Vec<String> {
    let mut flags: Vec<String> = screen_volume(directory).into();
    for node in &machine.nodes {
        flags.push(format!("--device=/dev/dri/{}", node.name));
    }
    if machine.ntsync.is_some() {
        flags.push(format!("--device={}", super::devices::NTSYNC));
    }
    let groups: std::collections::BTreeSet<u32> = machine
        .nodes
        .iter()
        .map(|node| node.gid)
        .chain(machine.ntsync)
        .filter(|gid| *gid != 0)
        .collect();
    for gid in groups {
        flags.push(format!("--group-add={gid}"));
    }
    if let Some(size) = shm_size(argv) {
        flags.push(format!("--shm-size={size}"));
    }
    crate::sandbox::labels::into_run(argv, &flags)
}

/// On the desktop edition every sandbox's run line carries its screen folder, empty while its owner keeps it from
/// drawing (screen.rs): a sandbox let draw later gets its socket within seconds, with no recreate. /dev/shm comes with
/// the folder; the GPU and /dev/ntsync only with the leave to draw, read when the line is built, so a sandbox let draw
/// after it was created (or created before either existed) gets them at its next recreate.
#[cfg(target_os = "linux")]
fn screen_mount(argv: Vec<String>, paths: &Paths) -> Vec<String> {
    if !super::has_screen(paths) {
        return argv;
    }
    let Some(slug) = screen_slug(&argv) else {
        return argv;
    };
    let runtime = options(&argv)
        .into_iter()
        .find(|(name, _)| name == "runtime")
        .and_then(|(_, value)| value);
    if runtime.is_some_and(|runtime| !super::screen::shares_sockets(&runtime)) {
        // Said only where the owner asked for windows by name: nobody else expects any.
        if super::screen::grants(paths).allowed.contains(&slug) {
            crate::ui::warn("This sandbox cannot show windows on this computer's screen: a Wayland socket cannot cross a Kata VM boundary (waypipe over vsock is not implemented).");
        }
        return argv;
    }
    match super::screen::prepare_directory(paths, &slug) {
        Ok(directory) => {
            let machine = devices_for(&slug, &super::screen::grants(paths), || Hardware {
                nodes: render_nodes(paths),
                ntsync: super::devices::ntsync_group(paths),
            });
            screen_line(&argv, &directory, &machine)
        }
        Err(err) => {
            crate::ui::warn(&format!(
                "This sandbox cannot show windows on this computer's screen: {}",
                err.0
            ));
            argv
        }
    }
}

/* (2026-12-07) THE DEVICES THE OWNER HANDS A SANDBOX (devices.rs says why each flag): game controllers, as the
controllers' cgroup rule, no CAP_MKNOD and the folder the controller service fills mounted at /dev/input read-only, and
with them /dev/ntsync for Wine unless the leave to draw brought it; and hardware virtualization, as /dev/kvm with the group that owns it. Read when the line
is built, so a grant reaches a sandbox at its next recreate, as the render nodes do. A privileged line already has every
device and a Kata line can reach none, so neither gets anything; a line that adds CAP_MKNOD back, or turns off SELinux's
labels for its container, could make or open a keyboard's file itself, so it gets no controllers. None of that touches
/dev/ntsync, which opens nothing but sync objects of its own: it comes with the controllers grant wherever the machine
has it, whether or not the controllers themselves can be handed out. */

/// What the owner grants the sandbox a run line is for.
#[cfg(target_os = "linux")]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct DeviceWants {
    controllers: bool,
    kvm: bool,
}

/// What this machine offers for them: whether controllers may be handed out here (the reason they may not), and
/// /dev/kvm's and /dev/ntsync's groups when there are those.
#[cfg(target_os = "linux")]
#[derive(Clone, Debug, PartialEq, Eq)]
struct DeviceMachine {
    controllers: std::result::Result<(), String>,
    kvm: Option<u32>,
    ntsync: Option<u32>,
}

/// Whether a capability as `--cap-add` names it is CAP_MKNOD (`MKNOD`, `cap_mknod`). Pure.
#[cfg(target_os = "linux")]
fn is_mknod(capability: &str) -> bool {
    let capability = capability.trim().to_ascii_uppercase();
    capability.strip_prefix("CAP_").unwrap_or(&capability) == "MKNOD"
}

/// The run line with the devices the owner grants, put in right after `run`, and a sentence for each grant it could not
/// carry. Pure.
#[cfg(target_os = "linux")]
fn device_line(
    argv: &[String],
    wants: DeviceWants,
    input: &Path,
    machine: &DeviceMachine,
) -> (Vec<String>, Vec<String>) {
    let mut said = Vec::new();
    if !wants.controllers && !wants.kvm {
        return (argv.to_vec(), said);
    }
    let given = options(argv);
    let runtime = given
        .iter()
        .find(|(name, _)| name == "runtime")
        .and_then(|(_, value)| value.as_deref());
    if runtime.is_some_and(|runtime| !super::screen::shares_sockets(runtime)) {
        said.push("This sandbox runs in a microVM, which reaches neither this computer's game controllers nor its hardware virtualization.".to_string());
        return (argv.to_vec(), said);
    }
    if read_line(argv).privileged {
        said.push("This sandbox runs privileged (its own Docker), so it already reaches every device on this computer; its game controller and virtual machine grants add nothing.".to_string());
        return (argv.to_vec(), said);
    }
    let mut flags = Vec::new();
    if wants.controllers {
        let adds_mknod = given
            .iter()
            .any(|(name, value)| name == "cap-add" && value.as_deref().is_some_and(is_mknod));
        let unlabelled = given.iter().any(|(name, value)| {
            name == "security-opt"
                && value
                    .as_deref()
                    .is_some_and(|value| matches!(value, "label=disable" | "label:disable"))
        });
        let refusal = match &machine.controllers {
            Err(why) => Some(why.clone()),
            Ok(()) if adds_mknod => Some("its run line adds the MKNOD capability back, with which it could make a keyboard's device file itself".to_string()),
            Ok(()) if unlabelled => Some("its run line turns off SELinux's labels for its container (label=disable), the guard that keeps it from the keyboard's device file".to_string()),
            Ok(()) => None,
        };
        match refusal {
            Some(why) => said.push(format!("This sandbox gets no game controllers: {why}.")),
            None => flags.extend([
                format!("--device-cgroup-rule={}", super::devices::CGROUP_RULE),
                "--cap-drop=MKNOD".to_string(),
                "-v".to_string(),
                format!("{}:/dev/input:ro", input.display()),
            ]),
        }
        match machine.ntsync {
            // The leave to draw brought it.
            _ if given.iter().any(|(name, value)| {
                name == "device" && value.as_deref() == Some(super::devices::NTSYNC)
            }) => {}
            Some(gid) => add_device(&mut flags, super::devices::NTSYNC, gid),
            None => said.push(format!(
                "This sandbox gets no fast Windows synchronization: {}",
                super::devices::NO_NTSYNC
            )),
        }
    }
    if wants.kvm {
        match machine.kvm {
            Some(gid) => add_device(&mut flags, "/dev/kvm", gid),
            None => said.push(format!(
                "This sandbox gets no hardware virtualization: {}",
                super::devices::NO_KVM
            )),
        }
    }
    (crate::sandbox::labels::into_run(argv, &flags), said)
}

/// `--device` for `device`, and `--group-add` for the group owning it unless that is root's or already added. Pure.
#[cfg(target_os = "linux")]
fn add_device(flags: &mut Vec<String>, device: &str, gid: u32) {
    flags.push(format!("--device={device}"));
    let group = format!("--group-add={gid}");
    if gid != 0 && !flags.contains(&group) {
        flags.push(group);
    }
}

/// A sandbox's run line with the devices its owner grants it (devices.rs), read when the line is built. Either edition.
#[cfg(target_os = "linux")]
fn device_mount(argv: Vec<String>, paths: &Paths) -> Vec<String> {
    let Some(slug) = screen_slug(&argv) else {
        return argv;
    };
    let grants = super::devices::grants(paths);
    let wants = DeviceWants {
        controllers: grants.controllers.contains(&slug),
        kvm: grants.kvm.contains(&slug),
    };
    if !wants.controllers && !wants.kvm {
        return argv;
    }
    let Ok(input) = super::devices::input_directory(paths, &slug) else {
        return argv;
    };
    let machine = DeviceMachine {
        controllers: if wants.controllers {
            super::devices::controllers_ready(paths)
        } else {
            Ok(())
        },
        kvm: super::devices::kvm_group(paths),
        ntsync: super::devices::ntsync_group(paths),
    };
    let (argv, said) = device_line(&argv, wants, &input, &machine);
    for sentence in said {
        crate::ui::warn(&sentence);
    }
    argv
}

/// What a run line says that the decision turns on.
#[derive(Debug, Default, PartialEq, Eq)]
struct Line {
    privileged: bool,
    requires_vm: bool,
    /// Why a microVM cannot honour this line, one sentence per flag, in the order they appear.
    blockers: Vec<String>,
}

/* `docker run`'s options that take a value as the next word. Everything up to the image is an option, and a word that
follows one of these is its value, not the image: without the list a `--name x` would end the options at `x`. A long
option missing here is read as a switch, which is what every unknown one in the run contract's lines is. */
const VALUE_OPTIONS: &[&str] = &[
    "add-host",
    "annotation",
    "attach",
    "blkio-weight",
    "blkio-weight-device",
    "cap-add",
    "cap-drop",
    "cgroup-parent",
    "cgroupns",
    "cidfile",
    "cpu-count",
    "cpu-percent",
    "cpu-period",
    "cpu-quota",
    "cpu-rt-period",
    "cpu-rt-runtime",
    "cpu-shares",
    "cpus",
    "cpuset-cpus",
    "cpuset-mems",
    "detach-keys",
    "device",
    "device-cgroup-rule",
    "device-read-bps",
    "device-read-iops",
    "device-write-bps",
    "device-write-iops",
    "dns",
    "dns-option",
    "dns-opt",
    "dns-search",
    "domainname",
    "entrypoint",
    "env",
    "env-file",
    "expose",
    "gpus",
    "group-add",
    "health-cmd",
    "health-interval",
    "health-retries",
    "health-start-interval",
    "health-start-period",
    "health-timeout",
    "hostname",
    "ip",
    "ip6",
    "ipc",
    "isolation",
    "kernel-memory",
    "label",
    "label-file",
    "link",
    "link-local-ip",
    "log-driver",
    "log-opt",
    "mac-address",
    "memory",
    "memory-reservation",
    "memory-swap",
    "memory-swappiness",
    "mount",
    "name",
    "net",
    "net-alias",
    "network",
    "network-alias",
    "oom-score-adj",
    "pid",
    "pids-limit",
    "platform",
    "publish",
    "pull",
    "restart",
    "runtime",
    "security-opt",
    "shm-size",
    "stop-signal",
    "stop-timeout",
    "storage-opt",
    "sysctl",
    "tmpfs",
    "ulimit",
    "user",
    "userns",
    "uts",
    "volume",
    "volume-driver",
    "volumes-from",
    "workdir",
];

/// The one-letter options that take a value (`-e`, `-v`, `-p`, …); the rest (`-d`, `-i`, `-t`) are switches.
const VALUE_SHORTS: &[char] = &['a', 'c', 'e', 'h', 'l', 'm', 'p', 'u', 'v', 'w'];

/// Each option of a run line as (long name, value), short ones under their long names, up to the image. Pure.
fn options(argv: &[String]) -> Vec<(String, Option<String>)> {
    indexed_options(argv)
        .into_iter()
        .map(|(_, name, value)| (name, value))
        .collect()
}

fn indexed_options(argv: &[String]) -> Vec<(usize, String, Option<String>)> {
    let mut words = argv.iter().skip(usize::from(
        argv.first().is_some_and(|first| first == "run"),
    ));
    let mut found = Vec::new();
    while let Some(word) = words.next() {
        let index = argv.len() - words.len() - 1;
        if word == "--" {
            break;
        }
        if let Some(long) = word.strip_prefix("--") {
            let (name, value) = match long.split_once('=') {
                Some((name, value)) => (name.to_string(), Some(value.to_string())),
                None if VALUE_OPTIONS.contains(&long) => (long.to_string(), words.next().cloned()),
                None => (long.to_string(), None),
            };
            found.push((index, name, value));
        } else if let Some(short) = word.strip_prefix('-').filter(|short| !short.is_empty()) {
            // `-v x`, `-vx`, `-v=x`; a cluster of switches (`-it`) carries no value.
            let mut letters = short.chars();
            let letter = letters.next().unwrap_or_default();
            if VALUE_SHORTS.contains(&letter) {
                let rest: String = letters.collect();
                let value = if rest.is_empty() {
                    words.next().cloned()
                } else {
                    Some(rest.trim_start_matches('=').to_string())
                };
                found.push((index, long_of(letter).to_string(), value));
            }
        } else {
            break;
        }
    }
    found
}

/// Remove only the Docker capability option itself, preserving option values and the image command.
fn without_ptrace(mut argv: Vec<String>) -> Vec<String> {
    for (index, name, value) in indexed_options(&argv).into_iter().rev() {
        if name == "cap-add"
            && value.as_deref().is_some_and(|cap| {
                cap.eq_ignore_ascii_case("SYS_PTRACE") || cap.eq_ignore_ascii_case("CAP_SYS_PTRACE")
            })
        {
            let count = if argv[index] == "--cap-add" { 2 } else { 1 };
            argv.drain(index..index + count);
        }
    }
    argv
}

/// The line as one that is not started privileged. Everything else it asks for stays, a graphics card among it.
fn without_privileged(mut argv: Vec<String>) -> Vec<String> {
    for (index, name, _) in indexed_options(&argv).into_iter().rev() {
        if name == "privileged" {
            argv.remove(index);
        }
    }
    argv
}

/// The long name of a one-letter option the decision reads.
fn long_of(letter: char) -> &'static str {
    match letter {
        'v' => "volume",
        'e' => "env",
        'p' => "publish",
        'u' => "user",
        'w' => "workdir",
        'h' => "hostname",
        'l' => "label",
        'm' => "memory",
        'a' => "attach",
        _ => "cpu-shares",
    }
}

/// What a run line asks for that the decision reads. Pure.
fn read_line(argv: &[String]) -> Line {
    let mut line = Line::default();
    for (name, value) in options(argv) {
        let value = value.unwrap_or_default();
        match name.as_str() {
            "privileged" => {
                line.privileged |= !matches!(
                    value.as_str(),
                    "0" | "false" | "False" | "FALSE" | "f" | "F"
                )
            }
            "cap-add" if value.eq_ignore_ascii_case("ALL") => line.requires_vm = true,
            "network" | "net" | "pid" | "ipc" | "uts" => {
                if value == "host" || value.starts_with("container:") {
                    line.requires_vm = true;
                    line.blockers.push(format!(
                        "it shares a namespace a microVM cannot (--{name} {value})"
                    ));
                }
            }
            "volume" | "mount" => {
                let source = if name == "volume" {
                    bind_source(&value)
                } else {
                    mount_source(&value).unwrap_or_default()
                };
                if source.ends_with("docker.sock") {
                    line.requires_vm = true;
                    line.blockers
                        .push(format!("it binds the Docker socket ({source})"));
                }
            }
            "use-api-socket" => {
                line.requires_vm = true;
                line.blockers
                    .push("it is given the Docker API socket (--use-api-socket)".to_string());
            }
            "gpus" => line
                .blockers
                .push(format!(
                    "it passes a GPU through (--gpus={value}), and only this machine's own kernel has one: trust the sandbox with it (`ic os trust <slug>`), or leave its GPU or its Docker out"
                )),
            "runtime" => line
                .blockers
                .push(format!("its run line already names the {value} runtime")),
            _ => {}
        }
    }
    line
}

/// The host side of a `-v` spec.
fn bind_source(spec: &str) -> &str {
    spec.split(':').next().unwrap_or_default()
}

/// The source of a `--mount` spec (`type=bind,source=/x,target=/y`).
fn mount_source(spec: &str) -> Option<&str> {
    spec.split(',').find_map(|pair| {
        let (key, value) = pair.split_once('=')?;
        matches!(key, "source" | "src").then_some(value)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[cfg(target_os = "linux")]
    #[test]
    fn the_screen_folder_is_mounted_read_only() {
        assert_eq!(
            screen_volume(Path::new("/run/user/1000/intentic/screen/work")),
            [
                "-v".to_string(),
                "/run/user/1000/intentic/screen/work:/run/intentic/screen:ro".to_string()
            ]
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_machine_without_a_screen_or_a_line_without_a_sandbox_mounts_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::under(dir.path());
        std::fs::create_dir_all(paths.release().parent().unwrap()).unwrap();
        std::fs::write(paths.release(), r#"{"edition":"server"}"#).unwrap();
        let line = argv("run --label dev.intentic.sandbox=work img");
        assert_eq!(screen_mount(line.clone(), &paths), line);
        std::fs::write(paths.release(), r#"{"edition":"desktop"}"#).unwrap();
        for line in [
            argv("run img"),
            argv("run --runtime=kata --label dev.intentic.sandbox=work img"),
        ] {
            assert_eq!(screen_mount(line.clone(), &paths), line);
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn screen_identity_comes_only_from_a_valid_host_label_before_the_image() {
        assert_eq!(
            screen_slug(&argv("run --label dev.intentic.sandbox=work img")),
            Some("work".into())
        );
        assert_eq!(
            screen_slug(&argv("run --label=dev.intentic.sandbox=runner-lab img")),
            Some("runner-lab".into())
        );
        for line in [
            "run --label dev.intentic.sandbox=../bad img",
            "run -e dev.intentic.sandbox=work img",
            "run img --label dev.intentic.sandbox=work",
            "create --label dev.intentic.sandbox=work img",
        ] {
            assert_eq!(screen_slug(&argv(line)), None, "{line}");
        }
    }
    fn argv(words: &str) -> Vec<String> {
        words.split_whitespace().map(str::to_string).collect()
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_desktop_runc_line_gets_the_screen_folder_the_render_nodes_their_group_and_a_sized_shm() {
        let nodes = ["renderD128", "renderD129"].map(|name| RenderNode {
            name: name.into(),
            gid: 105,
        });
        let line = screen_line(
            &contract_line(""),
            Path::new("/run/user/1000/intentic/screen/work"),
            // The kernel's /dev/ntsync is root's, 0666.
            &Hardware {
                nodes: nodes.into(),
                ntsync: Some(0),
            },
        );
        // Everything right after `run`, in one place; the image's own line follows untouched.
        assert_eq!(
            line[..8],
            argv(
                "run -v /run/user/1000/intentic/screen/work:/run/intentic/screen:ro \
                 --device=/dev/dri/renderD128 --device=/dev/dri/renderD129 --device=/dev/ntsync --group-add=105 --shm-size=4096m"
            )[..]
        );
        assert_eq!(line[8..], contract_line("")[1..]);
        // A node root owns needs no group; a machine with no GPU still gets the folder and /dev/shm.
        let root_owned = Hardware {
            nodes: vec![RenderNode {
                name: "renderD128".into(),
                gid: 0,
            }],
            ntsync: None,
        };
        let line = screen_line(&argv("run --memory 8g img"), Path::new("/s"), &root_owned);
        assert_eq!(
            line,
            argv("run -v /s:/run/intentic/screen:ro --device=/dev/dri/renderD128 --shm-size=4096m --memory 8g img")
        );
        assert_eq!(
            screen_line(&argv("run img"), Path::new("/s"), &Hardware::default()),
            argv("run -v /s:/run/intentic/screen:ro --shm-size=2048m img")
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_sandbox_that_may_not_draw_gets_no_gpu_and_no_ntsync() {
        let machine = || Hardware {
            nodes: vec![RenderNode {
                name: "renderD128".into(),
                gid: 105,
            }],
            ntsync: Some(0),
        };
        let grants = super::super::screen::Grants {
            denied: ["work".to_string()].into(),
            ..Default::default()
        };
        assert_eq!(devices_for("home", &grants, machine), machine());
        assert_eq!(devices_for("work", &grants, machine), Hardware::default());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_kata_line_and_a_server_edition_get_no_gpu_and_no_shm() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::under(dir.path());
        std::fs::create_dir_all(paths.release().parent().unwrap()).unwrap();
        // The machine has a render node, so withholding it is the policy's doing.
        let dri = dir.path().join("dev/dri");
        std::fs::create_dir_all(&dri).unwrap();
        std::os::unix::fs::symlink("/dev/null", dri.join("renderD128")).unwrap();
        assert_eq!(render_nodes(&paths).len(), 1);
        std::fs::write(paths.release(), r#"{"edition":"desktop"}"#).unwrap();
        let kata = with_kata(&contract_line(""));
        assert_eq!(screen_mount(kata.clone(), &paths), kata);
        std::fs::write(paths.release(), r#"{"edition":"server"}"#).unwrap();
        let runc = contract_line("");
        assert_eq!(screen_mount(runc.clone(), &paths), runc);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn only_render_nodes_that_are_character_devices_are_read() {
        use std::os::unix::fs::MetadataExt;
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::under(dir.path());
        assert!(render_nodes(&paths).is_empty());
        let dri = dir.path().join("dev/dri");
        std::fs::create_dir_all(dri.join("by-path")).unwrap();
        for name in ["renderD128", "card0", "renderD"] {
            std::os::unix::fs::symlink("/dev/null", dri.join(name)).unwrap();
        }
        std::fs::write(dri.join("renderD129"), "not a device").unwrap();
        let gid = std::fs::metadata("/dev/null").unwrap().gid();
        assert_eq!(
            render_nodes(&paths),
            vec![RenderNode {
                name: "renderD128".into(),
                gid
            }]
        );
        for (name, render) in [
            ("renderD128", true),
            ("renderD7", true),
            ("card0", false),
            ("card1", false),
            ("renderD", false),
            ("renderD12x", false),
            ("by-path", false),
        ] {
            assert_eq!(is_render_node(name), render, "{name}");
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn shm_is_half_of_the_memory_cap_between_two_and_four_gib() {
        for (line, size) in [
            ("run --memory 6g img", Some("3072m")),
            ("run --memory=6144m img", Some("3072m")),
            ("run -m 7g img", Some("3584m")),
            ("run --memory 6GB img", Some("3072m")),
            ("run --memory 4g img", Some("2048m")),
            ("run --memory 2g img", Some("2048m")),
            ("run --memory 64g img", Some("4096m")),
            ("run img", Some("2048m")),
            ("run --memory lots img", Some("2048m")),
            // The image's line sized it itself: left alone.
            ("run --shm-size 2g --memory 12g img", None),
            // A memory flag after the image is the container's own argument.
            ("run img --memory 64g", Some("2048m")),
        ] {
            assert_eq!(shm_size(&argv(line)).as_deref(), size, "{line}");
        }
        assert_eq!(bytes_of("1024"), Some(1024));
        assert_eq!(bytes_of("1k"), Some(1024));
        assert_eq!(bytes_of("g"), None);
        assert_eq!(bytes_of("1.5g"), None);
    }

    #[cfg(target_os = "linux")]
    fn ready(kvm: Option<u32>) -> DeviceMachine {
        DeviceMachine {
            controllers: Ok(()),
            kvm,
            // The kernel's own: root's, 0666.
            ntsync: Some(0),
        }
    }

    #[cfg(target_os = "linux")]
    const BOTH: DeviceWants = DeviceWants {
        controllers: true,
        kvm: true,
    };

    #[cfg(target_os = "linux")]
    #[test]
    fn controllers_bring_the_input_rule_no_mknod_and_the_folder_read_only_and_kvm_its_device_and_group(
    ) {
        let input = Path::new("/run/intentic/input/games");
        let (line, said) = device_line(&contract_line(""), BOTH, input, &ready(Some(36)));
        assert!(said.is_empty(), "{said:?}");
        assert_eq!(
            line[..8],
            [
                "run",
                "--device-cgroup-rule=c 13:* rw",
                "--cap-drop=MKNOD",
                "-v",
                "/run/intentic/input/games:/dev/input:ro",
                "--device=/dev/ntsync",
                "--device=/dev/kvm",
                "--group-add=36",
            ]
        );
        assert_eq!(line[8..], contract_line("")[1..]);
        // Each alone; a /dev/kvm root owns needs no group.
        let only = |controllers, kvm| DeviceWants { controllers, kvm };
        assert_eq!(
            device_line(&argv("run img"), only(false, true), input, &ready(Some(0))).0,
            argv("run --device=/dev/kvm img")
        );
        assert_eq!(
            device_line(&argv("run img"), only(true, false), input, &ready(None)).0,
            [
                "run",
                "--device-cgroup-rule=c 13:* rw",
                "--cap-drop=MKNOD",
                "-v",
                "/run/intentic/input/games:/dev/input:ro",
                "--device=/dev/ntsync",
                "img"
            ]
        );
        // Nothing granted: the line as it was.
        assert_eq!(
            device_line(
                &argv("run img"),
                DeviceWants::default(),
                input,
                &ready(Some(36))
            ),
            (argv("run img"), vec![])
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn never_uinput_never_another_device_and_never_a_mknod_capability_with_controllers() {
        let (line, _) = device_line(
            &argv("run img"),
            BOTH,
            Path::new("/run/intentic/input/games"),
            &ready(Some(36)),
        );
        let joined = line.join(" ");
        assert!(!joined.contains("uinput"), "{joined}");
        assert!(!joined.contains("--cap-add"), "{joined}");
        assert!(!joined.contains("--privileged"), "{joined}");
        // The two devices a grant names, and nothing else from /dev.
        assert_eq!(
            line.iter()
                .filter(|word| word.starts_with("--device="))
                .collect::<Vec<_>>(),
            ["--device=/dev/ntsync", "--device=/dev/kvm"]
        );
        assert_eq!(
            line.iter()
                .filter(|word| word.starts_with("--device-cgroup-rule="))
                .count(),
            1
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_privileged_or_microvm_line_gets_no_devices_and_says_why() {
        let input = Path::new("/i");
        for (line, says) in [
            ("run --privileged img", "already reaches every device"),
            ("run --privileged=true img", "already reaches every device"),
            ("run --runtime=kata img", "microVM"),
            ("run --runtime kata-qemu img", "microVM"),
        ] {
            let (out, said) = device_line(&argv(line), BOTH, input, &ready(Some(36)));
            assert_eq!(out, argv(line), "{line}");
            assert_eq!(said.len(), 1, "{line}");
            assert!(said[0].contains(says), "{line}: {said:?}");
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn controllers_are_withheld_where_a_keyboard_could_be_reached_and_kvm_where_there_is_none() {
        let input = Path::new("/i");
        // The machine cannot keep a keyboard out: no controllers, KVM unaffected.
        // /dev/ntsync is no keyboard's way in, so it still comes with the grant.
        let unconfined = DeviceMachine {
            controllers: Err("SELinux is not enforcing on this computer".into()),
            kvm: Some(36),
            ntsync: Some(0),
        };
        let (line, said) = device_line(&argv("run img"), BOTH, input, &unconfined);
        assert_eq!(
            line,
            argv("run --device=/dev/ntsync --device=/dev/kvm --group-add=36 img")
        );
        assert_eq!(
            said,
            vec![
                "This sandbox gets no game controllers: SELinux is not enforcing on this computer."
            ]
        );
        // The image's own line adds CAP_MKNOD back, however spelled, or turns off SELinux's labels.
        for own in [
            "--cap-add=MKNOD",
            "--cap-add mknod",
            "--cap-add=CAP_MKNOD",
            "--security-opt label=disable",
            "--security-opt=label:disable",
        ] {
            let line = argv(&format!("run {own} img"));
            let (out, said) = device_line(
                &line,
                DeviceWants {
                    controllers: true,
                    kvm: false,
                },
                input,
                &ready(None),
            );
            assert_eq!(
                out,
                argv(&format!("run --device=/dev/ntsync {own} img")),
                "{own}"
            );
            assert!(
                said[0].starts_with("This sandbox gets no game controllers: its run line"),
                "{own}: {said:?}"
            );
        }
        // Every capability added (as the run contract never does) still loses MKNOD to the drop: Docker drops what
        // --cap-drop names from ALL.
        let (out, said) = device_line(
            &argv("run --cap-add=ALL img"),
            DeviceWants {
                controllers: true,
                kvm: false,
            },
            input,
            &ready(None),
        );
        assert!(said.is_empty());
        assert!(out.contains(&"--cap-drop=MKNOD".to_string()));
        // No /dev/kvm on this machine.
        let (out, said) = device_line(
            &argv("run img"),
            DeviceWants {
                controllers: false,
                kvm: true,
            },
            input,
            &ready(None),
        );
        assert_eq!(out, argv("run img"));
        assert!(said[0].contains("no /dev/kvm"), "{said:?}");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn ntsync_comes_with_controllers_only_where_the_machine_has_it_and_its_group_once() {
        let input = Path::new("/run/intentic/input/games");
        let controllers = DeviceWants {
            controllers: true,
            kvm: false,
        };
        // No /dev/ntsync (the module not loaded): the controllers still come, and the line says what is missing.
        let bare = DeviceMachine {
            ntsync: None,
            ..ready(None)
        };
        let (line, said) = device_line(&argv("run img"), controllers, input, &bare);
        assert!(!line.iter().any(|word| word.contains("ntsync")), "{line:?}");
        assert!(line.contains(&"--cap-drop=MKNOD".to_string()));
        assert_eq!(
            said,
            [format!(
                "This sandbox gets no fast Windows synchronization: {}",
                super::super::devices::NO_NTSYNC
            )]
        );
        // A sandbox that may draw has it already (`screen_line`), once.
        let drawing = argv("run --device=/dev/ntsync img");
        let (line, said) = device_line(&drawing, controllers, input, &ready(None));
        assert!(said.is_empty(), "{said:?}");
        assert_eq!(
            line.iter()
                .filter(|word| *word == "--device=/dev/ntsync")
                .count(),
            1
        );
        // KVM alone never brings it.
        let (line, _) = device_line(
            &argv("run img"),
            DeviceWants {
                controllers: false,
                kvm: true,
            },
            input,
            &ready(Some(0)),
        );
        assert_eq!(line, argv("run --device=/dev/kvm img"));
        // A node some rule gave a group gets that group, once, even when /dev/kvm shares it.
        let grouped = DeviceMachine {
            ntsync: Some(36),
            ..ready(Some(36))
        };
        let (line, said) = device_line(&argv("run img"), BOTH, input, &grouped);
        assert!(said.is_empty(), "{said:?}");
        assert_eq!(
            line[5..],
            argv("--device=/dev/ntsync --group-add=36 --device=/dev/kvm img")[..]
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn devices_follow_the_grants_file_for_the_lines_own_sandbox_only() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::under(dir.path());
        let line = argv("run --label dev.intentic.sandbox=games img");
        // Nothing granted: untouched, and the machine is not even asked.
        assert_eq!(device_mount(line.clone(), &paths), line);
        let grants = dir.path().join("var/lib/intentic-os");
        std::fs::create_dir_all(&grants).unwrap();
        std::fs::write(
            grants.join("devices-allowed.json"),
            r#"{"controllers":[],"kvm":["games"]}"#,
        )
        .unwrap();
        std::fs::create_dir_all(dir.path().join("dev")).unwrap();
        std::os::unix::fs::symlink("/dev/null", dir.path().join("dev/kvm")).unwrap();
        let out = device_mount(line.clone(), &paths);
        assert_eq!(out[1], "--device=/dev/kvm");
        // Another sandbox's line, and a line with no sandbox label, get nothing.
        let other = argv("run --label dev.intentic.sandbox=work img");
        assert_eq!(device_mount(other.clone(), &paths), other);
        assert_eq!(device_mount(argv("run img"), &paths), argv("run img"));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn mknod_is_read_however_a_capability_is_spelled() {
        for (capability, mknod) in [
            ("MKNOD", true),
            ("mknod", true),
            ("CAP_MKNOD", true),
            (" cap_mknod ", true),
            ("ALL", false),
            ("SYS_ADMIN", false),
            ("MKNODX", false),
        ] {
            assert_eq!(is_mknod(capability), mknod, "{capability}");
        }
    }

    /// A run line in the shape the run contract prints (_shared/sandbox-run sandboxRunArgv), with `extra` among its
    /// runtime directives.
    fn contract_line(extra: &str) -> Vec<String> {
        argv(&format!(
            "run -d --init --restart unless-stopped --stop-timeout 30 --name intentic-sandbox-work \
             --label dev.intentic.sandbox=work --network intentic-net-work --network-alias origin.local \
             --add-host host.docker.internal:host-gateway --dns 1.1.1.1 --log-driver=json-file --log-opt max-size=10m \
             --log-opt max-file=3 \
             --memory 12g --memory-swap 14g --cap-add=SYS_ADMIN {extra} -p 127.0.0.1:41234:8787 \
             -v intentic-workspace-work:/work -v intentic-history-work:/history \
             -v intentic-docker-work:/var/lib/docker -e SANDBOX_NAME=intentic-sandbox-work \
             -e SANDBOX_OVERLAY_RUNTIME=--privileged ghcr.io/intentic/sandbox:stable"
        ))
    }

    fn policy(isolation: Isolation) -> Policy {
        Policy {
            isolation,
            ..Policy::default()
        }
    }

    #[test]
    fn trusting_a_sandbox_keeps_the_rest_of_the_owners_file() {
        let owner = json!({ "isolation": "auto", "trusted": ["work"] });
        let both = with_trust(owner.clone(), "play", true);
        assert_eq!(
            both,
            json!({ "isolation": "auto", "trusted": ["work", "play"] })
        );
        assert_eq!(with_trust(both, "play", false), owner);
        assert_eq!(
            with_trust(json!("nonsense"), "work", true),
            json!({ "trusted": ["work"] })
        );
    }

    #[test]
    fn auto_puts_a_privileged_sandbox_in_a_microvm_and_leaves_the_rest_on_runc() {
        let auto = policy(Isolation::Auto);
        assert_eq!(
            vm_runtime(&contract_line("--privileged"), &auto, true),
            Decision::Kata
        );
        assert_eq!(
            vm_runtime(&contract_line("--privileged=true"), &auto, true),
            Decision::Kata
        );
        // Unprivileged, the word inside an env value, and an explicit false are all runc.
        assert_eq!(vm_runtime(&contract_line(""), &auto, true), Decision::Runc);
        assert_eq!(
            vm_runtime(&contract_line("--privileged=false"), &auto, true),
            Decision::Runc
        );
        assert_eq!(
            vm_runtime(
                &contract_line("--device=/dev/net/tun --cap-add=NET_ADMIN"),
                &auto,
                true
            ),
            Decision::Runc
        );
    }

    #[test]
    fn auto_denies_requires_vm_and_omits_the_debug_capability() {
        for extra in [
            "--pid=host",
            "--net host",
            "--use-api-socket",
            "-v /run/docker.sock:/api",
        ] {
            assert!(matches!(
                vm_runtime(&contract_line(extra), &Policy::default(), true),
                Decision::Refuse(_)
            ));
        }
        assert_eq!(
            vm_runtime(&contract_line("--cap-add=ALL"), &Policy::default(), true),
            Decision::Kata
        );
        let normal = contract_line("");
        assert_eq!(
            without_ptrace(contract_line(
                "--cap-add=SYS_PTRACE --cap-add cap_sys_ptrace"
            )),
            normal
        );
        let literal = argv("run -e --cap-add=SYS_PTRACE --name demo img --cap-add SYS_PTRACE");
        assert_eq!(without_ptrace(literal.clone()), literal);
    }

    #[test]
    fn vm_means_every_sandbox_and_container_means_none() {
        assert_eq!(
            vm_runtime(&contract_line(""), &policy(Isolation::Vm), true),
            Decision::Kata
        );
        assert_eq!(
            vm_runtime(
                &contract_line("--privileged"),
                &policy(Isolation::Container),
                true
            ),
            Decision::Runc
        );
        // container never asks dockerd anything it does not need: no runtime, no warning.
        assert_eq!(
            vm_runtime(
                &contract_line("--privileged"),
                &policy(Isolation::Container),
                false
            ),
            Decision::Runc
        );
    }

    #[test]
    fn a_required_microvm_without_the_runtime_is_refused() {
        assert_eq!(
            vm_runtime(
                &contract_line("--privileged"),
                &policy(Isolation::Auto),
                false
            ),
            Decision::Refuse("dockerd has no kata runtime".to_string())
        );
        assert_eq!(
            vm_runtime(&contract_line(""), &policy(Isolation::Vm), false),
            Decision::Refuse("dockerd has no kata runtime".to_string())
        );
        // Not wanted, nothing to say even without the runtime.
        assert_eq!(
            vm_runtime(&contract_line(""), &policy(Isolation::Auto), false),
            Decision::Runc
        );
    }

    #[test]
    fn a_microvm_refusal_names_the_incompatible_flag() {
        let vm = policy(Isolation::Vm);
        let because = |extra: &str| match vm_runtime(&contract_line(extra), &vm, true) {
            Decision::Refuse(why) => why,
            other => panic!("{extra}: {other:?}"),
        };
        assert!(because("--network host").contains("--network host"));
        assert!(because("--network=host").contains("--network host"));
        assert!(because("--net=host").contains("--net host"));
        assert!(because("--pid host").contains("--pid host"));
        assert!(because("--pid=host").contains("--pid host"));
        assert!(because("--ipc host").contains("--ipc host"));
        assert!(because("--ipc=container:other").contains("--ipc container:other"));
        assert!(because("--uts=host").contains("--uts host"));
        assert!(because("-v /var/run/docker.sock:/var/run/docker.sock")
            .contains("/var/run/docker.sock"));
        assert!(
            because("--volume=/run/docker.sock:/run/docker.sock:ro").contains("/run/docker.sock")
        );
        assert!(because("-v/var/run/docker.sock:/sock").contains("/var/run/docker.sock"));
        assert!(because(
            "--mount type=bind,source=/var/run/docker.sock,target=/var/run/docker.sock"
        )
        .contains("/var/run/docker.sock"));
        assert!(
            because("--mount=type=bind,src=/run/docker.sock,dst=/x").contains("/run/docker.sock")
        );
        assert!(because("--use-api-socket").contains("--use-api-socket"));
        // The run contract's GPU directive is always the attached spelling.
        assert!(because("--gpus=all").contains("--gpus=all"));
        assert!(because("--runtime=nvidia").contains("nvidia runtime"));
        assert!(because("--runtime nvidia").contains("nvidia runtime"));
        // The first blocker is the one said.
        assert!(because("--pid host --network host").contains("--pid host"));
    }

    #[test]
    fn the_sandboxs_own_network_and_volumes_are_no_blocker() {
        // The contract's `--network intentic-net-<slug>`, its named volumes, and a socket that is only an env value.
        let line = contract_line("--privileged -e DOCKER_HOST=unix:///var/run/docker.sock");
        assert_eq!(
            vm_runtime(&line, &policy(Isolation::Auto), true),
            Decision::Kata
        );
    }

    #[test]
    fn options_end_at_the_image_and_values_are_never_read_as_flags() {
        // `--name --privileged` names a container; it does not ask for privilege. And anything after the image is the
        // container's own command line.
        let line = argv("run -d --name --privileged img --privileged --network host");
        assert_eq!(read_line(&line), Line::default());
        let line = argv("run -it -e --privileged=yes -w /x --label --pid=host img");
        assert_eq!(read_line(&line), Line::default());
        // A run line with no leading `run` is read from its first word.
        assert!(read_line(&argv("--privileged img")).privileged);
    }

    #[test]
    fn the_runtime_goes_right_after_run_and_nowhere_else() {
        let line = argv("run -d --privileged --name x img");
        assert_eq!(
            with_kata(&line),
            argv("run --runtime=kata -d --privileged --name x img")
        );
        // Not a run line: left exactly as it is.
        assert_eq!(with_kata(&argv("create -d img")), argv("create -d img"));
        assert_eq!(with_kata(&[]), Vec::<String>::new());
    }

    #[test]
    fn default_policy_never_exposes_pairing_or_downgrades_privileged_jobs() {
        let policy = Policy::default();
        assert!(!policy.pair_on_lan);
        for flag in [
            "--privileged=1",
            "--privileged=True",
            "--privileged --privileged=false",
        ] {
            assert!(matches!(
                vm_runtime(&contract_line(flag), &policy, false),
                Decision::Refuse(_)
            ));
        }
        let shipped: Value = serde_json::from_str(include_str!(
            "../../../os/image/root/usr/lib/intentic-os/os.json"
        ))
        .unwrap();
        assert_eq!(merged(&[layer("image", shipped)]), (policy, Vec::new()));
    }

    #[test]
    fn dockers_runtime_list_is_read_by_its_key() {
        assert!(has_kata(
            r#"{"io.containerd.runc.v2":{"path":"runc"},"kata":{"runtimeType":"io.containerd.kata.v2"},"runc":{"path":"runc"}}"#
        ));
        assert!(!has_kata(
            r#"{"io.containerd.runc.v2":{"path":"runc"},"runc":{"path":"runc"}}"#
        ));
        assert!(!has_kata(r#"{"kata-qemu":{"path":"x"}}"#));
        assert!(!has_kata(""));
        assert!(!has_kata("Cannot connect to the Docker daemon"));
    }

    fn layer(name: &str, value: Value) -> (String, Value) {
        (name.to_string(), value)
    }

    #[test]
    fn the_owner_wins_key_by_key_over_the_shipped_defaults() {
        assert_eq!(merged(&[]), (Policy::default(), Vec::new()));
        let (policy, said) = merged(&[
            layer(
                "/usr/lib/intentic-os/os.json",
                json!({"isolation": "vm", "pairOnLan": true, "updates": "stage"}),
            ),
            layer("/etc/intentic/os.json", json!({"pairOnLan": false})),
        ]);
        assert_eq!(
            policy,
            Policy {
                isolation: Isolation::Vm,
                pair_on_lan: false,
                updates: Updates::Stage,
                own_sandbox: true,
                screen_lock: true
            }
        );
        assert!(said.is_empty());
        let (policy, _) = merged(&[
            layer("defaults", json!({"isolation": "vm"})),
            layer(
                "owner",
                json!({"isolation": "container", "updates": "off", "ownSandbox": false, "screenLock": false}),
            ),
        ]);
        assert_eq!(policy.isolation, Isolation::Container);
        assert_eq!(policy.updates, Updates::Off);
        assert!(!policy.own_sandbox && !policy.screen_lock);
    }

    #[test]
    fn a_value_nobody_knows_is_said_and_an_unknown_isolation_is_auto() {
        let (policy, said) = merged(&[
            layer("defaults", json!({"isolation": "container"})),
            layer(
                "/etc/intentic/os.json",
                json!({"isolation": "microvm", "pairOnLan": "yes", "updates": "daily", "ownSandbox": "no", "screenLock": 1}),
            ),
        ]);
        assert_eq!(policy, Policy::default());
        assert_eq!(said.len(), 5, "{said:?}");
        assert!(said[0].contains("/etc/intentic/os.json") && said[0].contains("auto"));
        let (policy, said) = merged(&[layer("owner", json!(["vm"]))]);
        assert_eq!(policy, Policy::default());
        assert_eq!(said.len(), 1);
    }

    #[test]
    fn the_egress_baseline_is_read_only_on_intentic_os_and_the_owner_wins() {
        use crate::sandbox::egress::policy::Profile;
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::under(dir.path());
        assert_eq!(egress(&paths), None);
        std::fs::create_dir_all(dir.path().join("usr/lib/intentic-os")).unwrap();
        std::fs::create_dir_all(dir.path().join("etc/intentic")).unwrap();
        std::fs::write(paths.release(), "{}").unwrap();
        std::fs::write(
            paths.policy_defaults(),
            r#"{"egress":{"minimum":"internet-only"}}"#,
        )
        .unwrap();
        std::fs::write(
            paths.policy_owner(),
            r#"{"isolation":"vm","egress":{"neverAllow":["10.0.0.0/8"]}}"#,
        )
        .unwrap();
        let (baseline, said) = egress(&paths).unwrap();
        assert_eq!(baseline.minimum, Profile::InternetOnly);
        assert_eq!(baseline.never_allow, vec!["10.0.0.0/8".to_string()]);
        assert!(said.is_empty());
    }

    #[test]
    fn the_files_on_disk_are_read_in_order_and_a_missing_one_says_nothing() {
        let dir = tempfile::tempdir().expect("tempdir");
        let paths = Paths::under(dir.path());
        assert_eq!(read(&paths), (Policy::default(), Vec::new()));
        let write = |path: std::path::PathBuf, text: &str| {
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        };
        write(
            paths.policy_defaults(),
            r#"{"isolation":"vm","pairOnLan":true}"#,
        );
        write(paths.policy_owner(), r#"{"pairOnLan":false}"#);
        let (policy, said) = read(&paths);
        assert_eq!(
            (policy.isolation, policy.pair_on_lan),
            (Isolation::Vm, false)
        );
        assert!(said.is_empty());
        write(paths.policy_owner(), "{not json");
        let (policy, said) = read(&paths);
        assert_eq!(
            (policy.isolation, policy.pair_on_lan),
            (Isolation::Vm, true)
        );
        assert_eq!(said.len(), 1);
    }
}
