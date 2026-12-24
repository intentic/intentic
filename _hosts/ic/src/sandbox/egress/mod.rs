pub mod facts;
pub mod policy;
pub mod render;
pub mod status;

use std::collections::HashMap;
use std::io::BufRead as _;
use std::time::Duration;

use serde_json::Value;

use crate::docker;
use crate::record;
use crate::sandbox::intent::{self, Action};
use crate::sandbox::lock::{self, Wait};
use crate::sandbox::{container_of, side, CONTAINER_PREFIX, PARKED_SUFFIX};
use crate::ui;
use crate::util::{bail, Result};
use facts::{Container, Net, Network, NoFence};
use policy::{Baseline, Kind, Policy, Profile};
use render::{Change, Way};
use status::Applied;

/* `ic sandbox egress` — WHAT A SANDBOX MAY REACH AROUND THE MACHINE IT RUNS ON (2026-10-27).

A sandbox reaches the internet and, through Docker's NAT, whatever its host reaches: the owner's LAN, the host itself,
networks behind a VPN, link-local metadata. Its agent is root in the container and may hold NET_ADMIN or run privileged,
so the fence lives in the host's network namespace, as nftables rules ic owns (render.rs says which and why). The
policy is the sandbox's channel record's (`egress_policy`, record.rs), so every restart path keeps it; the machine's
own word over it is `/etc/intentic/os.json`'s `egress` on Intentic OS, else `~/.intentic/egress.json`.

The rules go in through a short-lived helper container on the engine's host network, started from an image the engine
already has (the sandbox's own: it ships `nft`), never pulled. That reaches the right namespace wherever docker is: a
Linux server, ic's WSL engine, Intentic OS, Docker Desktop's VM, a remote engine.

FAIL CLOSED. A sandbox whose effective policy is not open, running, whose rules cannot be put in, is stopped, with the
reason left in its restart intent, and its status says `failed` with the same reason. An engine that cannot take rules
at all (no nftables in its kernel, an image without nft) is `unsupported`: the policy is held and nothing enforces it.

ic checks no signature and no tightening: its local caller is the machine's owner. The machine agent is the gate for a
change that comes from anywhere else. */

/// How long one helper run may take: an image start and one nft transaction.
const HELPER_LIMIT: Duration = Duration::from_secs(60);
/// The file inside the sandbox the status is written to (the contract's EGRESS_STATUS_FILE).
pub const STATUS_FILE: &str = "/run/intentic/egress.json";
/// What the helper's read prints between the resolvers and the table.
const MARK: &str = "@@ic-egress@@";

/* ---- The machine's baseline ---- */

/// The machine's baseline, with a sentence for anything in it that did not read.
pub fn baseline() -> (Baseline, Vec<String>) {
    if let Some(on_os) = crate::os::policy::egress(&crate::os::Paths::here()) {
        return on_os;
    }
    let path = crate::logfile::intentic_home().join("egress.json");
    let name = path.display().to_string();
    let tightest = |why: String| {
        let baseline = Baseline {
            minimum: Profile::InternetOnly,
            never_allow: Vec::new(),
        };
        let said = format!("{name} {why}; every sandbox is held at internet-only until it reads.");
        (baseline, vec![said])
    };
    let text = match std::fs::read_to_string(&path) {
        Ok(text) => text,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return (Baseline::default(), Vec::new());
        }
        Err(err) => return tightest(format!("could not be read ({err})")),
    };
    match serde_json::from_str::<Value>(&text) {
        Ok(value) => policy::baseline_over(Baseline::default(), &name, &value),
        Err(_) => tightest("is not JSON".to_string()),
    }
}

/* ---- What docker says ---- */

/// One container's inspect object, None when docker says it has no such container.
fn inspect_container(name: &str) -> Result<Option<Value>> {
    let ran = docker::capture_bounded(
        &["inspect", "--type", "container", name],
        docker::READ_LIMIT,
    )?;
    match docker::presence_of(ran.code, ran.timed_out, &ran.stderr) {
        docker::Presence::Absent => return Ok(None),
        docker::Presence::Unknown(why) => bail!("{why}"),
        docker::Presence::Exists => {}
    }
    match objects(&ran.stdout).into_iter().next() {
        Some(inspected) => Ok(Some(inspected)),
        None => bail!("docker's answer about it did not read"),
    }
}

/// The list `docker inspect` prints, empty when it is none. Pure.
fn objects(stdout: &str) -> Vec<Value> {
    serde_json::from_str(stdout).unwrap_or_default()
}

/// The networks named, each docker knows; one it says it has not is left out.
fn inspect_networks(names: &[String]) -> Result<Vec<Network>> {
    let mut args: Vec<&str> = vec!["network", "inspect"];
    args.extend(names.iter().map(String::as_str));
    let ran = docker::capture_bounded(&args, docker::READ_LIMIT)?;
    let found: Vec<Network> = objects(&ran.stdout).iter().map(facts::network).collect();
    for name in names {
        if found.iter().any(|network| network.name == *name) || no_such_network(&ran.stderr, name) {
            continue;
        }
        let why = if ran.timed_out {
            format!(
                "docker did not answer within {} seconds",
                docker::READ_LIMIT.as_secs()
            )
        } else {
            first_line(&ran.stderr).to_string()
        };
        let why = if why.is_empty() {
            why
        } else {
            format!(": {why}")
        };
        bail!("docker did not describe the network {name}{why}");
    }
    Ok(found)
}

/// Whether docker's own words are that it has no network of this name: `network <name> not found`, or an older one's
/// `No such network: <name>`. Pure.
fn no_such_network(stderr: &str, name: &str) -> bool {
    stderr.lines().map(str::trim).any(|line| {
        line.ends_with(&format!("network {name} not found"))
            || line.ends_with(&format!("No such network: {name}"))
    })
}

/// What one sandbox's fence is read from.
#[derive(Default)]
struct Seen {
    slug: String,
    /// Docker's own object, None when it has no such container.
    inspected: Option<Value>,
    container: Option<Container>,
    networks: Vec<Network>,
    /// Docker did not say, and why: none of the above is then an answer. A sandbox read as gone because an engine was
    /// busy would have its rules taken out while it runs.
    unsure: Option<String>,
}

impl Seen {
    fn running(&self) -> bool {
        self.container
            .as_ref()
            .is_some_and(|container| container.running)
    }
}

/// What docker says of `slug`. `before` is the shared networks ic fenced it on: with no container (removed, or between
/// Compose's remove and create) they stay fenced (facts.rs `fence`). One that is gone is left out by docker, and its
/// fence with it.
fn see(slug: &str, before: &[String]) -> Seen {
    let inspected = match inspect_container(&container_of(slug)) {
        Ok(inspected) => inspected,
        Err(err) => {
            return Seen {
                slug: slug.to_string(),
                unsure: Some(format!("docker did not say what it runs as: {}", err.0)),
                ..Seen::default()
            }
        }
    };
    let container = inspected.as_ref().map(facts::container);
    let mut names: Vec<String> = container
        .iter()
        .flat_map(|container| &container.attachments)
        .map(|attachment| attachment.network.clone())
        .collect();
    let own = crate::sandbox::trash::network(slug);
    if !names.contains(&own) {
        names.push(own);
    }
    if container.is_none() {
        for name in before {
            if !names.contains(name) {
                names.push(name.clone());
            }
        }
    }
    let (networks, unsure) = match inspect_networks(&names) {
        Ok(networks) => (networks, None),
        Err(err) => (Vec::new(), Some(err.0)),
    };
    Seen {
        slug: slug.to_string(),
        networks,
        inspected,
        container,
        unsure,
    }
}

/// How long docker may have taken not to answer and still be asked again.
const ASK_AGAIN: Duration = Duration::from_secs(5);

/// [`see`]. A docker that would not say, and said so at once, may only be busy: it is asked again before a sandbox is
/// closed over it.
fn look(slug: &str, before: &[String]) -> Seen {
    let since = std::time::Instant::now();
    let mut seen = see(slug, before);
    // allow(product-polling): the pause before the second and the third try.
    for _ in 0..2 {
        if seen.unsure.is_none() || since.elapsed() > ASK_AGAIN {
            break;
        }
        std::thread::sleep(Duration::from_millis(500));
        seen = see(slug, before);
    }
    seen
}

/// Whether another side of this computer keeps the sandbox (side.rs): its policy is that side's, and so are its rules.
fn kept_elsewhere(seen: &Seen) -> Option<side::Side> {
    seen.inspected
        .as_ref()
        .and_then(side::created_on_inspected)
        .and_then(|created| side::elsewhere(Some(&created), &side::here()))
}

/* ---- The helper ---- */

/// What a helper run came to.
#[derive(Clone, Debug, PartialEq)]
enum Helper {
    Ran(String),
    /// The engine cannot take rules: said for the status.
    Unsupported(String),
    /// It ran and refused, or could not be run.
    Failed(String),
}

/// A run that ended badly for a reason its caller may know what to do about.
#[derive(Debug)]
struct Refused {
    /// Docker's words, and the sentence a status gives them.
    said: String,
    why: String,
    /// It was ended at the limit: what it was doing may or may not have been done.
    late: bool,
}

/// The images a helper may be started from, in the order to try them.
#[derive(Default)]
struct Images {
    all: Vec<String>,
    /// Docker was asked which images its sandboxes run and did not say, so none here is no proof that it has none.
    silent: bool,
}

/// The images the helper may start from: `IC_EGRESS_IMAGE` first, then the images the engine's sandboxes run, which the
/// engine already holds (nothing is ever pulled: an engine may reach no registry).
fn helper_images(preferred: &[String]) -> Images {
    let mut images: Vec<String> = Vec::new();
    let mut push = |image: String| {
        if !image.is_empty() && !images.contains(&image) {
            images.push(image);
        }
    };
    if let Ok(image) = std::env::var("IC_EGRESS_IMAGE") {
        push(image);
    }
    for image in preferred {
        push(image.clone());
    }
    let names = docker::ps_names(true, &format!("^{CONTAINER_PREFIX}"));
    for name in names.iter().flatten().take(8) {
        push(docker::inspect(name, "{{.Image}}").unwrap_or_default());
    }
    Images {
        all: images,
        silent: names.is_none(),
    }
}

/// The `docker run` that starts the helper: the host's network, NET_ADMIN and nothing else, as root, never pulled. Pure.
fn helper_args(name: &str, entrypoint: &str, image: &str, args: &[&str]) -> Vec<String> {
    let mut out: Vec<String> = [
        "run",
        "--rm",
        "-i",
        "--name",
        name,
        "--network",
        "host",
        "--cap-drop",
        "ALL",
        "--cap-add",
        "NET_ADMIN",
        "--user",
        "0:0",
        "--pull",
        "never",
        "--log-driver",
        "none",
        "--label",
        "dev.intentic.kind=egress-helper",
        "--entrypoint",
        entrypoint,
        image,
    ]
    .iter()
    .map(|word| word.to_string())
    .collect();
    out.extend(args.iter().map(|arg| arg.to_string()));
    out
}

/// Whether docker said the image has no such program, so the next image is tried. Pure.
fn missing_program(stderr: &str) -> bool {
    let lower = stderr.to_lowercase();
    lower.contains("executable file not found")
        || lower.contains("no such file or directory: unknown")
}

/// Whether nft's own refusal says the kernel has no nf_tables (or no part the rules use). Pure.
fn kernel_cannot(stderr: &str) -> bool {
    let lower = stderr.to_lowercase();
    lower.contains("protocol not supported")
        || lower.contains("operation not supported")
        || lower.contains("address family not supported")
}

/// Runs `docker <args>` with `input` on its stdin and says what came of it. An `Err` is docker's own words for the
/// caller to read: a missing program is one image's lack, not a refusal of the rules.
fn asked(args: &[&str], input: &[u8], late: &str) -> std::result::Result<Helper, Refused> {
    let ran = match intentic_bounded::capture_with_input(
        docker::command(args),
        input,
        HELPER_LIMIT,
        intentic_bounded::Reach::Child,
    ) {
        Ok(ran) => ran,
        Err(err) => {
            return Ok(Helper::Failed(format!("docker could not be run: {err}")));
        }
    };
    if ran.timed_out {
        return Err(Refused {
            said: String::new(),
            why: format!("{late} did not finish within {}s", HELPER_LIMIT.as_secs()),
            late: true,
        });
    }
    if ran.success() {
        return Ok(Helper::Ran(ran.stdout));
    }
    let said = ran.stderr.trim().to_string();
    if !missing_program(&said) && kernel_cannot(&said) {
        return Ok(Helper::Unsupported(format!(
            "this engine's kernel cannot take nftables rules ({}): run sandboxes on an engine whose kernel has nf_tables",
            first_line(&said)
        )));
    }
    Err(Refused {
        why: format!("nft refused the rules: {}", first_lines(&said)),
        said,
        late: false,
    })
}

/// How many names one helper is tried under. A process of the same number on the other side of the computer, or one
/// that was killed, may hold the first.
const NAMES: usize = 3;

/// One helper from one image; None when the image has no such program.
fn run_from(
    image: &str,
    attempt: usize,
    entrypoint: &str,
    args: &[&str],
    input: &[u8],
) -> Option<Helper> {
    let mut why = String::new();
    for again in 0..NAMES {
        let more = match again {
            0 => String::new(),
            again => format!("-{again}"),
        };
        let name = format!("intentic-egress-{}-{attempt}{more}", std::process::id());
        let argv = helper_args(&name, entrypoint, image, args);
        let refs: Vec<&str> = argv.iter().map(String::as_str).collect();
        let refused = match asked(&refs, input, "the helper that puts the rules in") {
            Ok(came) => return Some(came),
            Err(refused) => refused,
        };
        if refused.late {
            docker::quiet(&["rm", "-f", &name]);
            return Some(Helper::Failed(refused.why));
        }
        if missing_program(&refused.said) {
            return None;
        }
        why = refused.why;
        if !name_still_taken(&refused.said) {
            break;
        }
    }
    Some(Helper::Failed(why))
}

/// Runs `entrypoint` in a helper from the first of `images` that has it.
fn run_helper(images: &Images, entrypoint: &str, args: &[&str], input: &[u8]) -> Helper {
    if images.all.is_empty() {
        // An engine that did not say is not one that has none: read as unsupported, it would leave a sandbox unfenced.
        if images.silent {
            return Helper::Failed(
                "docker did not say which images it has to put the rules in with".to_string(),
            );
        }
        return Helper::Unsupported(
            "no image on this engine to put the rules in with: the rules go in from a sandbox's own image, and none is here yet".to_string(),
        );
    }
    images
        .all
        .iter()
        .enumerate()
        .find_map(|(attempt, image)| run_from(image, attempt, entrypoint, args, input))
        .unwrap_or_else(|| {
            Helper::Unsupported(
                "no image on this engine has nft: update the sandbox (its newer images carry nftables), or name one that does in IC_EGRESS_IMAGE".to_string(),
            )
        })
}

fn first_line(text: &str) -> &str {
    text.lines().next().unwrap_or_default().trim()
}

fn first_lines(text: &str) -> String {
    text.lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .take(4)
        .collect::<Vec<_>>()
        .join(" / ")
}

/// The table as a read found it.
#[derive(Debug, Default)]
enum Table {
    /// The engine's host has none.
    Absent,
    Held(Value),
    /// It is there and did not read, or nobody asked.
    #[default]
    Unknown,
}

/// What the engine's host says before anything is changed: the resolvers docker forwards to, and the table as it is.
#[derive(Debug, Default)]
struct Engine {
    resolvers: Vec<Net>,
    table: Table,
}

/// The read the helper does: the host's resolv.conf (docker's own resolver forwards to these, from the container's
/// side of the fence), then our table as JSON when there is one.
const READ_SCRIPT: &str = "cat /etc/resolv.conf 2>/dev/null; echo '@@ic-egress@@'; \
command -v nft >/dev/null 2>&1 || { echo 'nft: executable file not found' >&2; exit 127; }; \
nft list tables inet >/dev/null || exit 3; \
if nft list tables inet | grep -qx 'table inet intentic_egress'; then nft -j list table inet intentic_egress; else echo '{}'; fi";

/// The last line of the rules handed to [`WRITE_SCRIPT`].
const END: &str = "# whole";

/// What [`WRITE_SCRIPT`] says once nft took the rules.
const TAKEN: &str = "applied";

/// The write the helper does. To nft, rules cut off at the end of a line are rules, and the first lines of ours take
/// the old chains out: only what arrived to its last line is handed on.
const WRITE_SCRIPT: &str = "command -v nft >/dev/null 2>&1 || { echo 'nft: executable file not found' >&2; exit 127; }; \
rules=$(cat); case $rules in *'# whole') ;; *) echo 'they did not arrive whole' >&2; exit 1 ;; esac; \
printf '%s\\n' \"$rules\" | nft -f - && echo applied";

/// Reads the engine's host; the failure is a [`Helper`] that is not `Ran`.
fn read_engine(images: &Images) -> std::result::Result<Engine, Helper> {
    match run_helper(images, "sh", &["-c", READ_SCRIPT], b"") {
        Helper::Ran(out) => Ok(engine_of(&out)),
        other => Err(other),
    }
}

/// The read's output taken apart. Pure.
fn engine_of(out: &str) -> Engine {
    let (resolv, table) = out.split_once(MARK).unwrap_or(("", out));
    let table = match serde_json::from_str::<Value>(table.trim()) {
        Err(_) => Table::Unknown,
        Ok(table) if table.get("nftables").is_some() => Table::Held(table),
        Ok(_) => Table::Absent,
    };
    Engine {
        resolvers: facts::resolvers(resolv),
        table,
    }
}

fn whole(script: &str) -> String {
    format!("{script}{END}\n")
}

/// What a write came to. One that ended well and did not say that nft took the rules put none in. Pure.
fn taken(came: Helper) -> Helper {
    match came {
        Helper::Ran(out) if out.trim() != TAKEN => Helper::Failed(
            "the helper that puts the rules in ended without a word of them".to_string(),
        ),
        came => came,
    }
}

/// Puts the rules in through a one-shot helper.
fn apply_script(images: &Images, script: &str) -> Helper {
    taken(run_helper(
        images,
        "sh",
        &["-c", WRITE_SCRIPT],
        whole(script).as_bytes(),
    ))
}

/* ---- Deciding ---- */

/// Each hostname entry as the host resolved it: what the status lists as `resolved`.
type Resolved = Vec<(String, Vec<String>)>;

/// What to do for one sandbox, before the engine is touched.
#[derive(Clone, Debug, PartialEq)]
enum Plan {
    /// Nothing to fence: open, or a network of its own with no traffic.
    Off,
    Fence {
        sandbox: Box<render::Sandbox>,
        resolved: Resolved,
        /// The neverAllow's hostnames, to keep for a time they do not resolve.
        never_resolved: Resolved,
    },
    /// Rules cannot be drawn yet (no container, no address): kept, not failed.
    Pending(String),
    /// Rules can never be drawn for it as it runs.
    Cannot(String),
    /// Docker did not say what there is to fence.
    Unsure(String),
}

/// Resolve a hostname on the host, bounded: a resolver that hangs costs at most a few seconds, and an unresolved name
/// opens nothing.
fn resolve(name: &str) -> Vec<Net> {
    use std::net::ToSocketAddrs;
    let (send, receive) = std::sync::mpsc::channel();
    let owned = name.to_string();
    std::thread::spawn(move || {
        let found: Vec<Net> = (owned.as_str(), 0)
            .to_socket_addrs()
            .map(|addresses| {
                addresses
                    .filter_map(|address| Net::parse(&address.ip().to_string()))
                    .collect()
            })
            .unwrap_or_default();
        let _ = send.send(found);
    });
    let mut found = receive
        .recv_timeout(Duration::from_secs(3))
        .unwrap_or_default();
    found.sort();
    found.dedup();
    found
}

fn texts(nets: &[Net]) -> Vec<String> {
    nets.iter().map(|net| net.text.clone()).collect()
}

/// The machine's neverAllow in addresses: a hostname that does not resolve refuses what it last resolved to.
#[derive(Default)]
struct Never {
    nets: Vec<Net>,
    host: bool,
    resolved: Resolved,
}

fn never(entries: &[String], before: &Resolved, resolve: &dyn Fn(&str) -> Vec<Net>) -> Never {
    let mut all = Never::default();
    for to in entries {
        match policy::destination_kind(to) {
            Some(Kind::Host) => all.host = true,
            Some(Kind::V4 | Kind::V6) => all.nets.extend(Net::parse(to)),
            Some(Kind::Name) => {
                let mut found = resolve(to);
                if found.is_empty() {
                    found = before
                        .iter()
                        .filter(|(last, _)| last == to)
                        .flat_map(|(_, addresses)| addresses)
                        .filter_map(|address| Net::parse(address))
                        .collect();
                    let said = if found.is_empty() {
                        "it refuses nothing until it does"
                    } else {
                        "what it last resolved to stays refused"
                    };
                    ui::warn(&format!(
                        "the machine's neverAllow names {to}, which did not resolve on the host: {said}."
                    ));
                }
                if !found.is_empty() {
                    all.resolved.push((to.clone(), texts(&found)));
                }
                all.nets.extend(found);
            }
            None => {}
        }
    }
    all
}

/// One sandbox's plan, from its held policy, the baseline, what docker said, and the resolvers its engine's host names.
/// `before` is what the neverAllow's hostnames last resolved to. `resolve` answers a hostname.
fn plan(
    seen: &Seen,
    held: Option<&Policy>,
    baseline: &Baseline,
    engine_resolvers: &[Net],
    before: &Resolved,
    resolve: &dyn Fn(&str) -> Vec<Net>,
) -> Plan {
    if !needs_rules(held, baseline) {
        return Plan::Off;
    }
    if let Some(why) = &seen.unsure {
        return Plan::Unsure(why.clone());
    }
    let container = seen.container.as_ref();
    if container.is_some_and(|container| {
        let off = |on: &facts::Attachment| on.addresses.is_empty();
        container.network_mode == "none" && container.attachments.iter().all(off)
    }) {
        return Plan::Off;
    }
    let fence = match facts::fence(&seen.slug, container, &seen.networks) {
        Ok(fence) => fence,
        Err(NoFence::NotYet(why)) if !seen.running() => return Plan::Pending(why),
        Err(NoFence::NotYet(why) | NoFence::Never(why)) => return Plan::Cannot(why),
    };
    let refused = never(&baseline.never_allow, before, resolve);
    let mut resolved: Resolved = Vec::new();
    let held = held.cloned().unwrap_or_else(Policy::open);
    let ways: Vec<Way> = policy::canonical(&held)
        .allow
        .iter()
        .map(|entry| {
            let kind = policy::destination_kind(&entry.to);
            let nets = match kind {
                Some(Kind::V4 | Kind::V6) => Net::parse(&entry.to).into_iter().collect(),
                Some(Kind::Name) => {
                    let found = resolve(&entry.to);
                    if !resolved.iter().any(|(seen, _)| *seen == entry.to) {
                        resolved.push((entry.to.clone(), texts(&found)));
                    }
                    found
                }
                Some(Kind::Host) | None => Vec::new(),
            };
            Way {
                to: entry.to.clone(),
                nets,
                host: kind == Some(Kind::Host),
                ports: entry.ports.clone(),
                protocol: entry.protocol,
            }
        })
        .collect();
    let mut resolvers: Vec<Net> = container
        .map(|container| container.dns.clone())
        .unwrap_or_default();
    resolvers.extend(engine_resolvers.iter().cloned());
    resolvers.retain(facts::is_private);
    resolvers.sort();
    resolvers.dedup();
    Plan::Fence {
        sandbox: Box::new(render::Sandbox {
            slug: seen.slug.clone(),
            fence,
            never: refused.nets,
            never_host: refused.host,
            resolvers,
            ways,
        }),
        resolved,
        never_resolved: refused.resolved,
    }
}

/* ---- Applying ---- */

/// One sandbox's outcome, as its status will say it.
#[derive(Clone, Debug, Default, PartialEq)]
struct Outcome {
    state: &'static str,
    reason: Option<String>,
    matched: Option<&'static str>,
    resolved: Resolved,
    /// Nothing of it is in the table any more.
    cleared: bool,
    /// The rules it had stand, and so does what was said of them.
    stands: bool,
}

/// One sandbox on its way through.
struct Case {
    seen: Seen,
    held: Option<Policy>,
    /// What ic did for it last.
    last: Option<Applied>,
    id: String,
    outcome: Outcome,
    fenced_networks: Vec<String>,
    never_resolved: Resolved,
}

/// One change for the table, and the case it is for: a stale sweep's is for none.
struct Pending {
    case: Option<usize>,
    change: Change,
}

/// The policy the sandbox's record holds. A record that does not read holds one nobody knows: the tightest there is.
fn held_of(slug: &str) -> Option<Policy> {
    match record::read(slug) {
        Ok(record) => record.egress,
        Err(err) => {
            ui::warn(&format!(
                "{slug} is held at internet-only, with no way through, until its record reads: {}",
                err.0
            ));
            Some(Policy {
                profile: Profile::InternetOnly,
                allow: Vec::new(),
            })
        }
    }
}

/// Settle the rules of `slugs` (every sandbox this side keeps when None), and say what came of each. Never stops a
/// flow: a sandbox whose rules cannot go in is failed closed here, and the caller's own work goes on.
pub fn settle(slugs: Option<&[String]>) -> HashMap<String, Value> {
    settle_closing(slugs, true, None)
}

/// [`settle`], failing closed only when `close` says so: `set` tries a new policy without stopping anything, and
/// refuses it when its rules do not go in.
///
/// With a `follower` (`--follow`), FAST: no read of the engine first (its resolvers are the follower's, read when it
/// started), one `nft -f` through the follower's kept helper, and nothing swept that this call was not asked about.
fn settle_closing(
    slugs: Option<&[String]>,
    close: bool,
    follower: Option<&mut Follower>,
) -> HashMap<String, Value> {
    let (baseline, said) = baseline();
    for sentence in said {
        ui::warn(&sentence);
    }
    let scope = match slugs {
        Some(slugs) => slugs.to_vec(),
        None => crate::sandbox::live_slugs().unwrap_or_else(status::remembered),
    };
    let mut cases = cases(&scope, &baseline);
    if cases.is_empty() {
        return HashMap::new();
    }
    let (engine, not_read, mut via) = match follower {
        Some(follower) => {
            let engine = Engine {
                resolvers: follower.resolvers.clone(),
                table: Table::Unknown,
            };
            (engine, None, Via::Kept(follower))
        }
        None => {
            let containers = cases.iter().filter_map(|case| case.seen.container.as_ref());
            let preferred: Vec<String> = containers.map(|box_| box_.image.clone()).collect();
            let images = helper_images(&preferred);
            let (engine, not_read) = match read_engine(&images) {
                Ok(engine) => (engine, None),
                Err(why) => (Engine::default(), Some(why)),
            };
            (engine, not_read, Via::Once(images))
        }
    };
    // What the table holds: read, or, when it was not, what ic remembers having put in.
    let in_table: Vec<String> = match &engine.table {
        Table::Held(table) => status::ids_in(table).into_iter().collect(),
        Table::Absent => Vec::new(),
        Table::Unknown => cases
            .iter()
            .filter(|case| case.last.is_some())
            .map(|case| case.id.clone())
            .collect(),
    };
    let mut changes: Vec<Pending> = Vec::new();
    for (index, case) in cases.iter_mut().enumerate() {
        let there = not_read.is_none() && in_table.contains(&case.id);
        let change = decide(case, &baseline, &engine.resolvers, not_read.as_ref(), there);
        changes.extend(change.map(|change| Pending {
            case: Some(index),
            change,
        }));
    }
    if matches!(engine.table, Table::Held(_)) {
        changes.extend(swept(&cases, &in_table));
    }
    if !changes.is_empty() {
        apply(&mut via, &mut cases, &changes);
    }
    cases
        .into_iter()
        .map(|case| {
            (
                case.seen.slug.clone(),
                finish(case, &baseline, &engine, close),
            )
        })
        .collect()
}

/// Those of `slugs` there is anything to do for. Only a sandbox whose policy fences it, or that ic put rules in for
/// before, costs anything: a machine where nobody set a policy asks the engine nothing.
fn cases(slugs: &[String], baseline: &Baseline) -> Vec<Case> {
    let mut all = Vec::new();
    for slug in slugs {
        let held = held_of(slug);
        let last = status::read_applied(slug);
        if !needs_rules(held.as_ref(), baseline) && last.is_none() {
            continue;
        }
        let before = last.as_ref().map(|last| last.fenced_networks.as_slice());
        let seen = look(slug, before.unwrap_or_default());
        if kept_elsewhere(&seen).is_some() {
            continue;
        }
        all.push(Case {
            seen,
            held,
            last,
            id: render::id(slug),
            outcome: Outcome::default(),
            fenced_networks: Vec::new(),
            never_resolved: Vec::new(),
        });
    }
    all
}

/// Plans one case: writes down its outcome, and answers the change that will decide it otherwise. `there` says whether
/// the table was read and holds its chains.
fn decide(
    case: &mut Case,
    baseline: &Baseline,
    resolvers: &[Net],
    not_read: Option<&Helper>,
    there: bool,
) -> Option<Change> {
    let before = case.last.as_ref().map(|last| last.never_resolved.clone());
    // An engine that cannot take rules holds none. One that failed to answer may, and they are remembered until it does.
    let unread = matches!(not_read, Some(Helper::Failed(_) | Helper::Ran(_)));
    let planned = plan(
        &case.seen,
        case.held.as_ref(),
        baseline,
        resolvers,
        &before.unwrap_or_default(),
        &resolve,
    );
    match planned {
        Plan::Off => {
            case.outcome = Outcome {
                state: "off",
                cleared: !unread,
                ..Outcome::default()
            };
            there.then(|| Change::Remove(case.id.clone()))
        }
        Plan::Pending(why) => {
            // Addresses a stopped container held may be another's by now: what was put in for them goes.
            case.outcome = Outcome {
                state: "pending",
                reason: Some(why),
                cleared: !unread,
                ..Outcome::default()
            };
            there.then(|| Change::Remove(case.id.clone()))
        }
        Plan::Cannot(why) => {
            case.outcome = Outcome {
                state: "failed",
                reason: Some(format!("the fence cannot be drawn: {why}")),
                ..Outcome::default()
            };
            None
        }
        Plan::Unsure(why) => {
            // What is in the table fences it still, if it was put in for this policy.
            let stands = there && stood_for(case, baseline);
            if stands {
                ui::warn(&format!("{} keeps the rules it has: {why}", case.seen.slug));
            }
            case.outcome = Outcome {
                state: "failed",
                reason: Some(why),
                stands,
                ..Outcome::default()
            };
            None
        }
        Plan::Fence {
            sandbox,
            resolved,
            never_resolved,
        } => {
            case.fenced_networks = sandbox.fence.networks.clone();
            case.never_resolved = never_resolved;
            case.outcome = Outcome {
                matched: Some(sandbox.fence.matched.word()),
                resolved,
                ..Outcome::default()
            };
            match not_read {
                None => return Some(Change::Fence(*sandbox)),
                Some(why) => case.outcome.came(why),
            }
            None
        }
    }
}

impl Outcome {
    /// What came of the rules that were to fence it.
    fn came(&mut self, came: &Helper) {
        let (state, reason) = match came {
            Helper::Ran(_) => ("enforced", None),
            Helper::Unsupported(why) => ("unsupported", Some(why.clone())),
            Helper::Failed(why) => ("failed", Some(why.clone())),
        };
        self.state = state;
        self.reason = reason;
    }
}

/// Whether the rules ic put in last are this policy's, under this baseline, and went in.
fn stood_for(case: &Case, baseline: &Baseline) -> bool {
    let held = case.held.as_ref();
    let effective = effective(held, baseline);
    case.last.as_ref().is_some_and(|last| {
        last.state == "enforced"
            && last.holds_for(&policy::revision(held), effective, &baseline.never_allow)
    })
}

fn effective(held: Option<&Policy>, baseline: &Baseline) -> Profile {
    policy::effective_profile(&held.cloned().unwrap_or_else(Policy::open), baseline)
}

/// Chains of sandboxes no longer on this engine go too, whichever side put them in. Docker is asked which are on it
/// only after the table was read: one that another ic made and fenced in between is on both. A sandbox this side
/// remembers is not swept, since Compose removes a container before it makes the next one; the round settles it.
fn swept(cases: &[Case], in_table: &[String]) -> Vec<Pending> {
    let mut known: Vec<String> = cases.iter().map(|case| case.id.clone()).collect();
    if in_table.iter().all(|id| known.contains(id)) {
        return Vec::new();
    }
    let Some(live) = crate::sandbox::live_slugs() else {
        return Vec::new();
    };
    known.extend(
        live.iter()
            .chain(&status::remembered())
            .map(|slug| render::id(slug)),
    );
    in_table
        .iter()
        .filter(|id| !known.contains(id))
        .map(|id| Pending {
            case: None,
            change: Change::Remove(id.clone()),
        })
        .collect()
}

/// Put the changes in, in one transaction; when it is refused, each sandbox's alone, so one sandbox's refusal fails
/// only that sandbox.
fn apply(via: &mut Via, cases: &mut [Case], changes: &[Pending]) {
    let all: Vec<Change> = changes
        .iter()
        .map(|pending| pending.change.clone())
        .collect();
    let whole = via.nft(&render::transaction(&all));
    let alone = matches!(whole, Helper::Failed(_)) && changes.len() > 1;
    for pending in changes {
        let came = if alone {
            via.nft(&render::transaction(std::slice::from_ref(&pending.change)))
        } else {
            whole.clone()
        };
        let Some(index) = pending.case else { continue };
        let outcome = &mut cases[index].outcome;
        if matches!(pending.change, Change::Fence(_)) {
            outcome.came(&came);
        }
        if !matches!(came, Helper::Ran(_)) {
            outcome.cleared = false;
        }
    }
}

/// Closes what failed, keeps what was done, and tells the sandbox. Answers its status.
fn finish(mut case: Case, baseline: &Baseline, engine: &Engine, close: bool) -> Value {
    let slug = case.seen.slug.clone();
    let held = case.held.as_ref();
    let advisory = case.seen.container.as_ref().map(facts::advisory);
    if case.outcome.stands {
        return status::assemble(held, baseline, case.last.as_ref(), advisory);
    }
    // A sandbox docker said nothing of may be another side's, unless this one holds something of it.
    let may_run = case.seen.running()
        || (case.seen.unsure.is_some() && (held.is_some() || case.last.is_some()));
    if close && case.outcome.state == "failed" && may_run {
        let why = case.outcome.reason.take();
        let why = why.as_deref().unwrap_or("its rules could not be put in");
        case.outcome.reason = Some(fail_closed(&slug, why));
    }
    let now = crate::sandbox::now_ms();
    let blocked = match &engine.table {
        Table::Held(table) => status::blocked(table, &slug, now),
        _ => case.last.map(|last| last.blocked).unwrap_or_default(),
    };
    let outcome = case.outcome;
    let applied = Applied {
        revision: policy::revision(held),
        effective: effective(held, baseline).word().to_string(),
        never_allow: baseline.never_allow.clone(),
        state: outcome.state.to_string(),
        reason: outcome.reason,
        matched: outcome.matched.map(str::to_string),
        advisory,
        applied_at: (outcome.state == "enforced").then_some(now),
        resolved: outcome.resolved,
        blocked,
        fenced_networks: case.fenced_networks,
        never_resolved: case.never_resolved,
    };
    // Open, or a sandbox with no container left to fence: once nothing of it is in the table there is nothing to keep.
    let gone =
        outcome.state == "off" || (outcome.state == "pending" && case.seen.inspected.is_none());
    if gone && outcome.cleared {
        status::forget_applied(&slug);
    } else {
        status::write_applied(&slug, &applied);
    }
    let shown = status::assemble(held, baseline, Some(&applied), advisory);
    if case.seen.running() {
        write_inside(&slug, &shown);
    }
    shown
}

/// How long a stop may take to be done, `docker stop`'s own ten seconds of patience in it.
const STOP_LIMIT: Duration = Duration::from_secs(60);

/// FAIL CLOSED: stop a sandbox whose rules could not go in, saying why in its restart intent, and hold it stopped so
/// nothing starts it again unfenced behind the owner's back. Returns the reason its status gives.
fn fail_closed(slug: &str, why: &str) -> String {
    let container = container_of(slug);
    intent::leave(
        &container,
        Action::Stop,
        &format!("the egress fence could not be put in: {why}"),
    );
    let _ = docker::capture_bounded(&["stop", &container], STOP_LIMIT);
    let mut running = still_running(&container);
    if running.is_some() {
        let _ = docker::capture_bounded(&["kill", &container], STOP_LIMIT);
        running = still_running(&container);
    }
    if let Ok(saved) = record::read(slug) {
        let _ = record::write(
            slug,
            &record::ChannelRecord {
                held: true,
                ..saved
            },
        );
    }
    if let Some(said) = running {
        let reason = format!(
            "{why}. Its egress policy fences it, and it could not be stopped ({said}): it may be running unfenced. Stop it with docker stop {container}."
        );
        ui::warn(&format!("{slug} may be running unfenced: {reason}"));
        return reason;
    }
    let reason = format!(
        "{why}. Its egress policy fences it, so it was stopped rather than left running unfenced; start it again once the cause is fixed (ic sandbox start {slug})."
    );
    ui::warn(&format!("{slug} was stopped: {reason}"));
    reason
}

/// What says that it runs, None once docker says that it does not.
fn still_running(container: &str) -> Option<String> {
    match docker::container_read(container, "{{.State.Running}}") {
        Ok(Some(said)) if said.trim() != "false" => Some("docker still has it running".to_string()),
        Ok(_) => None,
        Err(why) => Some(why),
    }
}

/// The status, inside the sandbox, for its daemon and agents to read: a report, which the sandbox changing changes no
/// rule. Best effort and bounded: what answers in there is the sandbox's own, and must not hold up the next one's rules.
fn write_inside(slug: &str, shown: &Value) {
    let script = format!(
        "mkdir -p /run/intentic && cat > {STATUS_FILE}.tmp && mv {STATUS_FILE}.tmp {STATUS_FILE}"
    );
    let _ = intentic_bounded::capture_with_input(
        docker::command(&["exec", "-i", &container_of(slug), "sh", "-c", &script]),
        shown.to_string().as_bytes(),
        docker::READ_LIMIT,
        intentic_bounded::Reach::Child,
    );
}

/// Settles those of `slugs` no flow of ic's holds: one that is held is left to that flow, which settles its rules when
/// it is done. A lock that cannot be had at all is no reason to leave a sandbox unfenced.
fn settle_free(slugs: &[String], follower: Option<&mut Follower>) {
    let mut holds = Vec::new();
    let mut free: Vec<String> = Vec::new();
    for slug in slugs {
        match lock::hold(slug, Wait::Skip) {
            Ok(Some(held)) => {
                holds.push(held);
                free.push(slug.clone());
            }
            Ok(None) => {}
            Err(err) => {
                ui::warn(&format!("{slug}'s lock could not be taken: {}", err.0));
                free.push(slug.clone());
            }
        }
    }
    if !free.is_empty() {
        settle_closing(Some(&free), true, follower);
    }
}

/* ---- Lifecycle ---- */

/// Whether a held policy fences under this baseline. Pure.
fn needs_rules(held: Option<&Policy>, baseline: &Baseline) -> bool {
    effective(held, baseline) != Profile::Open
}

/// After a start, restart, recreate or setup ic performed: the sandbox's rules, synchronously, when it has a policy
/// that fences it or ic put rules in for it before. Nothing at all for a sandbox that never had any.
pub fn after_start(slug: &str) {
    settle(Some(&[slug.to_string()]));
}

/// [`after_start`] for a verb that may have named no sandbox (it then acted on the only one here).
pub fn after_start_of(slug: Option<&str>) {
    match slug {
        Some(slug) => after_start(slug),
        None => {
            let slugs = crate::sandbox::list_slugs();
            if slugs.len() == 1 {
                settle(Some(&slugs));
            }
        }
    }
}

/// `ic engine remove`, while the engine still answers: the whole table out of its host's namespace, which a removed
/// engine would otherwise leave behind for the next one to inherit.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn drop_table() {
    let images = helper_images(&[]);
    if let Ok(engine) = read_engine(&images) {
        if !matches!(engine.table, Table::Absent) {
            let _ = apply_script(&images, &render::without_table());
        }
    }
}

/// A sandbox removed: its chains and sets go, and what ic remembered of them. What an engine that does not answer may
/// still hold is remembered, and the watch's round takes it out.
pub fn forget(slug: &str) {
    if status::read_applied(slug).is_none() {
        return;
    }
    let images = helper_images(&[]);
    let Ok(engine) = read_engine(&images) else {
        return;
    };
    let id = render::id(slug);
    let there = match &engine.table {
        Table::Absent => false,
        Table::Unknown => true,
        Table::Held(table) => status::ids_in(table).contains(&id),
    };
    if there {
        let done = apply_script(&images, &render::transaction(&[Change::Remove(id)]));
        if !matches!(done, Helper::Ran(_)) {
            return;
        }
    }
    status::forget_applied(slug);
}

/// The watch's round (the machine agent runs `ic sandbox watch` every minute): every rule reasserted, the counters
/// read, each sandbox's status written into it. What fails is failed closed and said. With none named it is every
/// sandbox here and every one ic put rules in for that is gone since, so its rules go with it.
pub fn round(slug: Option<&str>) {
    let slugs: Vec<String> = match slug {
        Some(slug) => vec![slug.to_string()],
        None => {
            let mut slugs = crate::sandbox::list_slugs();
            for remembered in status::remembered() {
                if !slugs.contains(&remembered) {
                    slugs.push(remembered);
                }
            }
            slugs
        }
    };
    settle_free(&slugs, None);
}

/// A listing row's status: what the record holds, the baseline and what ic last did, with the container's own
/// privilege for `advisory`. Asks the engine nothing.
pub fn listed(slug: &str, held: Option<&Policy>, baseline: &Baseline, inspected: &Value) -> Value {
    let advisory = facts::advisory(&facts::container(inspected));
    status::assemble(
        held,
        baseline,
        status::read_applied(slug).as_ref(),
        Some(advisory),
    )
}

/* ---- The verbs ---- */

/// `ic sandbox egress <slug> --policy <JSON>`: the whole policy, saved only once its rules are in (or the sandbox is
/// not running, when they go in at its next start).
pub fn set(slug: &str, policy_json: &str, as_json: bool) -> Result<()> {
    if !crate::sandbox::is_slug(slug) {
        bail!("{}", crate::sandbox::missing(slug));
    }
    let asked = policy::parse(policy_json)?;
    let asked = policy::canonical(&asked);
    docker::require_daemon()?;
    let _held = lock::hold_for_person(slug)?;
    let before = status::read_applied(slug).map(|last| last.fenced_networks);
    let found = see(slug, &before.unwrap_or_default());
    if let Some(why) = &found.unsure {
        bail!(
            "{}",
            ui::explain(
                &format!("{slug}'s egress policy was left as it is."),
                Some(why),
                Some("set the policy again once docker answers."),
            )
        );
    }
    if found.inspected.is_none() && !docker::container_exists(&crate::sandbox::parked_of(slug)) {
        bail!("{}", crate::sandbox::missing(slug));
    }
    if let Some(keeper) = kept_elsewhere(&found) {
        bail!(
            "{}",
            ui::explain(
                &format!("{slug}'s egress policy was left as it is."),
                Some(&format!(
                    "{} It holds this sandbox's policy, and only ic there changes it.",
                    side::sentence(&keeper)
                )),
                Some(&format!(
                    "run the same command on that side ({}).",
                    keeper.name()
                )),
            )
        );
    }
    let saved = record::read(slug)?;
    let previous = saved.egress.clone();
    let running = found.running();
    // The record holds it while the rules go in, so the round that puts them in reads it; put back if they do not.
    record::write(
        slug,
        &record::ChannelRecord {
            egress: Some(asked.clone()),
            ..saved.clone()
        },
    )?;
    let statuses = settle_closing(Some(&[slug.to_string()]), false, None);
    let shown = statuses.get(slug).cloned();
    let state = shown
        .as_ref()
        .and_then(|shown| shown["state"].as_str())
        .unwrap_or("pending")
        .to_string();
    let refused = running && matches!(state.as_str(), "failed" | "unsupported");
    if refused {
        let reason = shown
            .as_ref()
            .and_then(|shown| shown["reason"].as_str())
            .unwrap_or("the rules could not be put in")
            .to_string();
        let now = record::read(slug)?;
        record::write(
            slug,
            &record::ChannelRecord {
                egress: previous.clone(),
                ..now
            },
        )?;
        // The rules the policy before it fenced with go back in (a sandbox stopped by the attempt stays stopped).
        settle(Some(&[slug.to_string()]));
        bail!(
            "{}",
            ui::explain(
                &format!("{slug}'s egress policy was not saved."),
                Some(&format!("its rules could not be put in: {reason}")),
                Some("fix what that names, then set the policy again."),
            )
        );
    }
    crate::sandbox::mirror::push(slug);
    let (baseline, _) = baseline();
    let shown = shown.unwrap_or_else(|| {
        status::assemble(
            Some(&asked),
            &baseline,
            status::read_applied(slug).as_ref(),
            None,
        )
    });
    if as_json {
        // The --json answer, the sandbox's EgressStatus on one line: stdout, whatever the human lines do.
        crate::sandbox::fix::report::emit(&shown.to_string());
    } else {
        ui::done(&format!(
            "{slug}'s egress policy is saved: {}",
            sentence(&shown)
        ));
    }
    Ok(())
}

/// The status in words. Pure.
fn sentence(shown: &Value) -> String {
    let profile = shown["effectiveProfile"].as_str().unwrap_or("open");
    match shown["state"].as_str().unwrap_or("off") {
        "off" => "open, nothing fenced.".to_string(),
        "enforced" => format!(
            "{profile}, enforced{}.",
            if shown["advisory"] == true {
                " (advisory: it runs privileged, as the host's root)"
            } else {
                ""
            }
        ),
        "pending" => format!("{profile}, put in when it next starts."),
        state => format!(
            "{profile}, {state}: {}",
            shown["reason"].as_str().unwrap_or("")
        ),
    }
}

/// `ic sandbox egress <slug> [--json]`: the sandbox's EgressStatus, its counters read fresh when it is fenced.
pub fn show(slug: &str, as_json: bool) -> Result<()> {
    if !crate::sandbox::is_slug(slug) {
        bail!("{}", crate::sandbox::missing(slug));
    }
    let held = record::read(slug)?.egress;
    let (baseline, _) = baseline();
    let mut applied = status::read_applied(slug);
    let running =
        docker::inspect(&container_of(slug), "{{.State.Running}}").as_deref() == Some("true");
    if running
        && applied
            .as_ref()
            .is_some_and(|applied| applied.state == "enforced")
    {
        if let Ok(Engine {
            table: Table::Held(table),
            ..
        }) = read_engine(&helper_images(&[]))
        {
            // Read again: a round may have written it while the engine was asked.
            applied = status::read_applied(slug);
            if let Some(applied) = applied.as_mut() {
                applied.blocked = status::blocked(&table, slug, crate::sandbox::now_ms());
                status::write_applied(slug, applied);
            }
        }
    }
    let advisory = inspect_container(&container_of(slug))
        .ok()
        .flatten()
        .map(|inspected| facts::advisory(&facts::container(&inspected)));
    let shown = status::assemble(held.as_ref(), &baseline, applied.as_ref(), advisory);
    if as_json {
        // The --json answer, the sandbox's EgressStatus on one line: stdout, whatever the human lines do.
        crate::sandbox::fix::report::emit(&shown.to_string());
        return Ok(());
    }
    ui::report(&format!("intentic · {slug}'s egress"), None);
    ui::plain(&sentence(&shown));
    for entry in shown["policy"]["allow"].as_array().into_iter().flatten() {
        ui::plain(&format!("  allow {}", entry));
    }
    for blocked in shown["blocked"].as_array().into_iter().flatten().take(10) {
        ui::plain(&format!(
            "  refused {}{} {} ×{}",
            blocked["to"].as_str().unwrap_or("?"),
            blocked["port"]
                .as_u64()
                .map(|port| format!(":{port}"))
                .unwrap_or_default(),
            blocked["protocol"].as_str().unwrap_or("?"),
            blocked["packets"]
        ));
    }
    Ok(())
}

/* ---- How the rules reach the engine ---- */

/// A one-shot helper per transaction (every flow, the watch), or the follower's kept one.
enum Via<'a> {
    Once(Images),
    Kept(&'a mut Follower),
}

impl Via<'_> {
    fn nft(&mut self, script: &str) -> Helper {
        match self {
            Via::Once(images) => apply_script(images, script),
            Via::Kept(follower) => follower.nft(script),
        }
    }
}

/// THE FOLLOWER'S KEPT HELPER. A one-shot helper costs an image start per transaction (most of a second on Docker
/// Desktop); a sandbox Compose recreated onto a new address must be fenced faster than that. So `--follow` keeps one
/// helper running on the host network (`sleep infinity`, ic's labels, NET_ADMIN alone) and puts each change in with
/// one `docker exec -i <helper> nft -f -`. It is named per side of the computer, so a follower started again (after a
/// kill that left it behind) takes the one there, and removed when the follower ends.
pub struct Follower {
    name: String,
    image: String,
    resolvers: Vec<Net>,
}

/// What a follower does with a helper of its name already on the engine.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Keep {
    /// None there: start one.
    Create,
    /// Running from an image that has nft: use it as it is.
    Reuse,
    /// Stopped, or from another image: remove it and start one.
    Replace,
}

/// The decision, from the existing helper's `{{.State.Running}} {{.Image}}` (None: there is none). Pure.
fn keep(existing: Option<(bool, &str)>, image: &str) -> Keep {
    match existing {
        None => Keep::Create,
        Some((true, have)) if have == image => Keep::Reuse,
        Some(_) => Keep::Replace,
    }
}

/// The kept helper's name on this side. Pure.
fn kept_name(side: &str) -> String {
    format!(
        "intentic-egress-follow-{}",
        &crate::util::sha256_hex(side.as_bytes())[..10]
    )
}

/// The `docker run` that starts the kept helper. Pure.
fn kept_args(name: &str, image: &str, side: &str) -> Vec<String> {
    [
        "run",
        "-d",
        "--name",
        name,
        "--restart",
        "no",
        "--network",
        "host",
        "--cap-drop",
        "ALL",
        "--cap-add",
        "NET_ADMIN",
        "--user",
        "0:0",
        "--pull",
        "never",
        "--log-driver",
        "none",
    ]
    .iter()
    .map(|word| word.to_string())
    .chain([
        "--label".to_string(),
        "dev.intentic.kind=egress-helper".to_string(),
        "--label".to_string(),
        format!("{}={side}", crate::sandbox::labels::SIDE),
        "--label".to_string(),
        format!("{}={}", crate::sandbox::labels::IC, crate::VERSION),
        "--entrypoint".to_string(),
        "sleep".to_string(),
        image.to_string(),
        "infinity".to_string(),
    ])
    .collect()
}

/// How often, and how far apart, the kept helper's name is asked for again while docker finishes removing the old one.
const HELPER_RESTART_TRIES: usize = 10;
const HELPER_RESTART_PAUSE: Duration = Duration::from_millis(200);

/// Whether docker refused a `run` because the name is still held by a container it is removing. Pure.
fn name_still_taken(stderr: &str) -> bool {
    let lower = stderr.to_lowercase();
    lower.contains("is already in use")
        || lower.contains("removal of container")
        || lower.contains("is already in progress")
}

/// Whether docker's refusal of an exec says the helper is gone or down, so it is started again once. Pure.
fn helper_gone(stderr: &str) -> bool {
    let lower = stderr.to_lowercase();
    lower.contains("no such container")
        || lower.contains("is not running")
        || lower.contains("is paused")
}

impl Follower {
    /// The kept helper up, from the first image that has nft, and the host's resolvers read through it. The failure is
    /// the reason it could not be.
    fn start(images: &Images) -> Result<Follower> {
        let side = side::here().wire();
        let name = kept_name(&side);
        let existing = docker::inspect(&name, "{{.State.Running}} {{.Image}}").map(|said| {
            let (running, image) = said.split_once(' ').unwrap_or((said.as_str(), ""));
            (running == "true", image.to_string())
        });
        let mut last = "no image on this engine has nft: update the sandbox, or name one that does in IC_EGRESS_IMAGE".to_string();
        for image in &images.all {
            let have = existing
                .as_ref()
                .map(|(running, have)| (*running, have.as_str()));
            if keep(have, image) != Keep::Reuse {
                docker::quiet(&["rm", "-f", &name]);
                let args = kept_args(&name, image, &side);
                let refs: Vec<&str> = args.iter().map(String::as_str).collect();
                if let Err(err) = docker::capture(&refs) {
                    last = format!("the follower's helper did not start: {}", err.0);
                    continue;
                }
            }
            let mut follower = Follower {
                name: name.clone(),
                image: image.clone(),
                resolvers: Vec::new(),
            };
            match follower.exec(&["sh", "-c", READ_SCRIPT], b"") {
                Ok(Helper::Ran(out)) => {
                    follower.resolvers = engine_of(&out).resolvers;
                    return Ok(follower);
                }
                Ok(Helper::Unsupported(why) | Helper::Failed(why)) => {
                    docker::quiet(&["rm", "-f", &name]);
                    bail!("{why}");
                }
                Err(refused) => {
                    docker::quiet(&["rm", "-f", &name]);
                    // An image without nft leaves it to the next one.
                    if !missing_program(&refused.said) {
                        bail!("{}", refused.why);
                    }
                }
            }
        }
        bail!("{last}")
    }

    /// `docker exec -i <helper> <argv>` with `input` on its stdin, bounded.
    fn exec(&self, argv: &[&str], input: &[u8]) -> std::result::Result<Helper, Refused> {
        let mut args: Vec<&str> = vec!["exec", "-i", &self.name];
        args.extend_from_slice(argv);
        asked(&args, input, "nft")
    }

    /// One transaction through the kept helper. A helper someone removed or stopped is started again; while docker is
    /// still removing the old one (its name "already in use", "removal in progress") it is asked again for a moment.
    /// A helper that cannot be had at all is never a reason to fail a sandbox: the transaction then goes the one-shot
    /// way, as a watch round's does (2026-10-27: a `docker rm -f` of the helper mid-follow made the restart race the
    /// removal, and the follower stopped a sandbox whose rules were still in the kernel).
    fn nft(&mut self, script: &str) -> Helper {
        for again in [false, true] {
            let refused = match self.exec(&["sh", "-c", WRITE_SCRIPT], whole(script).as_bytes()) {
                Ok(came) => return taken(came),
                Err(refused) => refused,
            };
            if missing_program(&refused.said) {
                return Helper::Failed(format!(
                    "executable file not found: {}",
                    first_line(&refused.said)
                ));
            }
            if !helper_gone(&refused.said) {
                return Helper::Failed(refused.why);
            }
            if again || !self.restart() {
                break;
            }
        }
        ui::warn("the follower's helper could not be started again: this change goes through a one-shot helper");
        apply_script(&helper_images(std::slice::from_ref(&self.image)), script)
    }

    /// The kept helper started again under its name, waiting out a removal docker has not finished. Whether it is up.
    fn restart(&mut self) -> bool {
        let args = kept_args(&self.name, &self.image, &side::here().wire());
        let refs: Vec<&str> = args.iter().map(String::as_str).collect();
        // allow(product-polling): retry while docker finishes removing the old helper of that name, HELPER_RESTART_TRIES at most.
        for _ in 0..HELPER_RESTART_TRIES {
            docker::quiet(&["rm", "-f", &self.name]);
            match docker::capture(&refs) {
                Ok(_) => return true,
                Err(err) if name_still_taken(&err.0) => std::thread::sleep(HELPER_RESTART_PAUSE),
                Err(_) => return false,
            }
        }
        false
    }

    /// The helper's resolvers read again (a laptop that changed networks has other ones).
    fn refresh(&mut self) {
        if let Ok(Helper::Ran(out)) = self.exec(&["sh", "-c", READ_SCRIPT], b"") {
            self.resolvers = engine_of(&out).resolvers;
        }
    }

    fn end(self) {
        docker::quiet(&["rm", "-f", &self.name]);
    }
}

/* ---- Following docker ---- */

/// What one docker event asks of the fence.
#[derive(Clone, Debug, PartialEq, Eq)]
enum Event {
    /// A sandbox started or joined or left a network: its own rules again.
    Sandbox(String),
    /// Some other container started, joined or left a network: the exclusions of every fenced sandbox sharing one
    /// may have changed.
    Other,
}

/// The event a `docker events --format '{{json .}}'` line is, if the fence cares; `name_of` answers a container id
/// (None for one already gone). Pure but for `name_of`.
fn event_of(line: &str, name_of: &dyn Fn(&str) -> Option<String>) -> Option<Event> {
    let event: Value = serde_json::from_str(line).ok()?;
    let attributes = &event["Actor"]["Attributes"];
    let name = match (event["Type"].as_str()?, event["Action"].as_str()?) {
        ("container", "start") => attributes["name"].as_str().map(str::to_string),
        ("network", "connect" | "disconnect") => name_of(attributes["container"].as_str()?),
        _ => return None,
    };
    let Some(name) = name else {
        // A container gone already (a disconnect at its removal): only what it shared matters.
        return Some(Event::Other);
    };
    let name = name.trim_start_matches('/');
    let slug = name
        .strip_prefix(CONTAINER_PREFIX)
        .filter(|_| !name.starts_with(crate::sandbox::TUNNEL_PREFIX))
        .map(|slug| slug.strip_suffix(PARKED_SUFFIX).unwrap_or(slug))
        .filter(|slug| crate::sandbox::is_slug(slug));
    Some(match slug {
        Some(slug) => Event::Sandbox(slug.to_string()),
        None => Event::Other,
    })
}

/// The sandboxes one burst of events asks to settle: each named sandbox, and on any other container's event every
/// sandbox ic has rules in for (its exclusions may name that container). In first-seen order, each once. Pure.
fn to_settle(events: &[Event], fenced: &[String]) -> Vec<String> {
    let mut slugs: Vec<String> = Vec::new();
    let mut add = |slug: &String| {
        if !slugs.contains(slug) {
            slugs.push(slug.clone());
        }
    };
    for event in events {
        match event {
            Event::Sandbox(slug) => add(slug),
            Event::Other => fenced.iter().for_each(&mut add),
        }
    }
    slugs
}

/// How long a burst of events is gathered after its first (Compose's `up` sends several at once), and at most.
const BURST_QUIET: Duration = Duration::from_millis(100);
const BURST_MAX: Duration = Duration::from_millis(500);
/// How often the follower reads the host's resolvers again.
const RESOLVERS_EVERY: Duration = Duration::from_secs(600);

/// The kept helper, started; an engine that cannot run one ends `--follow`. Its image is a sandbox's, so on an engine
/// with no sandbox yet there is none to start and nothing to fence: None, and it is asked again when one starts.
fn follower_if_any() -> Result<Option<Follower>> {
    let images = helper_images(&[]);
    if images.all.is_empty() {
        if images.silent {
            bail!("--follow could not start its helper: docker did not say which sandboxes it has");
        }
        return Ok(None);
    }
    match Follower::start(&images) {
        Ok(follower) => Ok(Some(follower)),
        Err(err) => bail!("--follow could not start its helper: {}", err.0),
    }
}

/// `ic sandbox egress --follow`: fences every sandbox start ic did not perform itself (Compose's `up`, Docker's own
/// restart policy, a person's `docker start`), and keeps every fenced sandbox's sibling exclusions current as other
/// containers come and go, with one `nft -f` through a kept helper per burst of events. Runs until stopped.
///
/// (2026-12-18) An engine with no sandbox on it (a server that runs only Compose stacks) has no image to keep the
/// helper in, and nothing to fence: the follower waits on docker's events and starts the helper with the first
/// sandbox, rather than exiting for the agent to start it again every minute, which logged the same refusal twice a
/// minute for weeks on such a machine.
pub fn follow() -> Result<()> {
    docker::require_daemon()?;
    let mut command = docker::command(&[
        "events",
        "--filter",
        "type=container",
        "--filter",
        "event=start",
        "--filter",
        "type=network",
        "--filter",
        "event=connect",
        "--filter",
        "event=disconnect",
        "--format",
        "{{json .}}",
    ]);
    command
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null());
    // Listened to before anything is settled: a sandbox that starts meanwhile waits in the channel rather than unfenced.
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(err) => bail!("could not run docker events: {err}"),
    };
    let stdout = child.stdout.take().expect("stdout was piped");
    let (send, lines) = std::sync::mpsc::channel::<String>();
    std::thread::spawn(move || {
        for line in std::io::BufReader::new(stdout).split(b'\n') {
            let Ok(line) = line else { break };
            if send
                .send(String::from_utf8_lossy(&line).into_owned())
                .is_err()
            {
                break;
            }
        }
    });
    // Everything as it stands first (the full round: read, sweep, apply), then every change docker reports.
    settle(None);
    let mut follower = match follower_if_any() {
        Ok(follower) => follower,
        Err(err) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(err);
        }
    };
    if follower.is_some() {
        ui::note("following docker's events: every sandbox start is fenced as it happens.");
    } else {
        ui::note("following docker's events: no sandbox on this engine yet, so nothing to fence until one starts.");
    }
    let mut resolvers_at = std::time::Instant::now();
    while let Ok(first) = lines.recv() {
        let began = std::time::Instant::now();
        let mut burst = vec![first];
        while began.elapsed() < BURST_MAX {
            match lines.recv_timeout(BURST_QUIET) {
                Ok(line) => burst.push(line),
                Err(_) => break,
            }
        }
        let name_of = |id: &str| docker::inspect(id, "{{.Name}}");
        let events: Vec<Event> = burst
            .iter()
            .filter_map(|line| event_of(line, &name_of))
            .collect();
        if events.is_empty() {
            continue;
        }
        if follower.is_none()
            && events
                .iter()
                .any(|event| matches!(event, Event::Sandbox(_)))
        {
            follower = match follower_if_any() {
                Ok(started) => started,
                Err(err) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(err);
                }
            };
            if follower.is_some() {
                ui::note(
                    "a sandbox started: every sandbox start is fenced as it happens from now on.",
                );
            }
        }
        let Some(follower) = follower.as_mut() else {
            continue;
        };
        if resolvers_at.elapsed() > RESOLVERS_EVERY {
            follower.refresh();
            resolvers_at = std::time::Instant::now();
        }
        let wanted = to_settle(&events, &status::remembered());
        settle_free(&wanted, Some(follower));
    }
    let _ = child.wait();
    if let Some(follower) = follower {
        follower.end();
    }
    bail!("docker's event stream ended (the engine stopped?): run `ic sandbox egress --follow` again once it is back.")
}

#[cfg(test)]
mod settle_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn fenced(allow: &str) -> Policy {
        policy::parse(&format!(r#"{{"profile":"internet-only","allow":{allow}}}"#)).unwrap()
    }

    fn running_on(network: &str, address: &str) -> Container {
        Container {
            running: true,
            network_mode: network.into(),
            attachments: vec![facts::Attachment {
                network: network.into(),
                addresses: vec![Net::parse(address).unwrap()],
            }],
            runtime: "runc".into(),
            dns: vec![],
            image: "sha256:abc".into(),
            privileged: false,
        }
    }

    fn own_network(slug: &str) -> Network {
        Network {
            name: crate::sandbox::trash::network(slug),
            subnets: vec![Net::parse("172.20.0.0/16").unwrap()],
            ours_for: Some(slug.into()),
            labelled: true,
            members: vec![],
            bridge: None,
        }
    }

    fn nas(name: &str) -> Vec<Net> {
        if name == "nas.lan" {
            vec![Net::parse("192.168.1.20").unwrap()]
        } else {
            vec![]
        }
    }

    /// What docker said of `work`: this container, on these networks.
    fn seen(container: Container, networks: Vec<Network>) -> Seen {
        Seen {
            slug: "work".into(),
            container: Some(container),
            networks,
            ..Seen::default()
        }
    }

    fn planned(seen: &Seen, held: Option<&Policy>, baseline: &Baseline) -> Plan {
        plan(seen, held, baseline, &[], &Vec::new(), &nas)
    }

    #[test]
    fn open_plans_nothing_and_the_baseline_minimum_fences_anyway() {
        let seen = seen(
            running_on("intentic-workspace-work", "172.20.0.2"),
            vec![own_network("work")],
        );
        assert_eq!(planned(&seen, None, &Baseline::default()), Plan::Off);
        let lifted = Baseline {
            minimum: Profile::InternetOnly,
            never_allow: vec![],
        };
        assert!(matches!(planned(&seen, None, &lifted), Plan::Fence { .. }));
    }

    #[test]
    fn a_fence_resolves_names_on_the_host_and_keeps_only_private_resolvers() {
        let container = Container {
            dns: vec![Net::parse("8.8.8.8").unwrap()],
            ..running_on("intentic-workspace-work", "172.20.0.2")
        };
        let baseline = Baseline {
            minimum: Profile::Open,
            never_allow: vec!["host".into(), "10.0.0.0/8".into()],
        };
        let resolvers = [Net::parse("192.168.1.1").unwrap()];
        let held = fenced(r#"[{"to":"nas.lan","ports":[445]},{"to":"gone.lan"},{"to":"host"}]"#);
        let Plan::Fence {
            sandbox, resolved, ..
        } = plan(
            &seen(container, vec![own_network("work")]),
            Some(&held),
            &baseline,
            &resolvers,
            &Vec::new(),
            &nas,
        )
        else {
            panic!("not fenced");
        };
        assert_eq!(sandbox.resolvers, resolvers.to_vec());
        assert!(sandbox.never_host);
        assert_eq!(sandbox.never, vec![Net::parse("10.0.0.0/8").unwrap()]);
        assert_eq!(
            resolved,
            vec![
                ("gone.lan".to_string(), vec![]),
                ("nas.lan".to_string(), vec!["192.168.1.20".to_string()])
            ]
        );
        assert_eq!(sandbox.fence.matched, facts::Match::Network);
    }

    #[test]
    fn a_name_the_machine_never_allows_refuses_what_it_last_resolved_to_while_it_does_not_resolve()
    {
        let seen = seen(
            running_on("intentic-workspace-work", "172.20.0.2"),
            vec![own_network("work")],
        );
        let refused = |name: &str, before: &Resolved| {
            let baseline = Baseline {
                minimum: Profile::InternetOnly,
                never_allow: vec![name.to_string()],
            };
            match plan(&seen, None, &baseline, &[], before, &nas) {
                Plan::Fence {
                    sandbox,
                    never_resolved,
                    ..
                } => (texts(&sandbox.never), never_resolved),
                other => panic!("{other:?}"),
            }
        };
        let keeps = |name: &str, address: &str| vec![(name.to_string(), vec![address.to_string()])];
        assert_eq!(
            refused("nas.lan", &keeps("nas.lan", "192.168.1.9")),
            (
                vec!["192.168.1.20".to_string()],
                keeps("nas.lan", "192.168.1.20")
            )
        );
        let last = keeps("gone.lan", "192.168.1.9");
        assert_eq!(
            refused("gone.lan", &last),
            (vec!["192.168.1.9".to_string()], last.clone())
        );
        assert_eq!(refused("other.lan", &last), (vec![], vec![]));
    }

    #[test]
    fn a_running_sandbox_that_cannot_be_matched_fails_and_a_stopped_one_waits() {
        let policy = fenced("[]");
        let of = |container: Container| {
            planned(
                &seen(container, vec![]),
                Some(&policy),
                &Baseline::default(),
            )
        };
        let host = Container {
            network_mode: "host".into(),
            ..running_on("host", "10.0.0.1")
        };
        assert!(matches!(of(host), Plan::Cannot(_)));
        let stopped = Container {
            running: false,
            attachments: vec![],
            ..running_on("proj_default", "10.0.0.1")
        };
        assert!(matches!(of(stopped), Plan::Pending(_)));
        let isolated = Container {
            attachments: vec![],
            ..running_on("none", "10.0.0.1")
        };
        assert_eq!(of(isolated), Plan::Off);
        // Made without a network and connected to one since: it has traffic, and is fenced.
        let joined = Container {
            network_mode: "none".into(),
            ..running_on("proj_default", "10.0.0.1")
        };
        assert!(matches!(of(joined), Plan::Fence { .. }));
        let unsure = Seen {
            slug: "work".into(),
            unsure: Some("docker did not answer".into()),
            ..Seen::default()
        };
        assert_eq!(
            planned(&unsure, Some(&policy), &Baseline::default()),
            Plan::Unsure("docker did not answer".into())
        );
    }

    #[test]
    fn the_helper_is_the_hosts_network_net_admin_alone_and_never_a_pull() {
        let args = helper_args("intentic-egress-1-0", "nft", "sha256:abc", &["-f", "-"]);
        let joined = args.join(" ");
        assert!(joined.starts_with("run --rm -i --name intentic-egress-1-0 --network host --cap-drop ALL --cap-add NET_ADMIN"));
        assert!(joined.contains("--pull never"));
        assert!(joined.ends_with("--entrypoint nft sha256:abc -f -"));
        assert!(missing_program("docker: Error response from daemon: failed to create task: exec: \"nft\": executable file not found in $PATH"));
        assert!(kernel_cannot(
            "Error: Could not process rule: Operation not supported"
        ));
        assert!(!kernel_cannot("Error: syntax error, unexpected newline"));
    }

    #[test]
    fn the_read_splits_the_hosts_resolvers_from_the_table() {
        let engine = engine_of("nameserver 192.168.65.7\n@@ic-egress@@\n{\"nftables\":[{\"chain\":{\"name\":\"sbx_abcdefabcdef_input\"}}]}\n");
        assert_eq!(engine.resolvers, vec![Net::parse("192.168.65.7").unwrap()]);
        let Table::Held(table) = engine.table else {
            panic!("{engine:?}");
        };
        assert_eq!(status::ids_in(&table).len(), 1);
        let none = engine_of("nameserver 1.1.1.1\n@@ic-egress@@\n{}\n");
        assert!(matches!(none.table, Table::Absent));
        // A table that did not read is not one that is not there.
        for torn in ["{\"nftables\":[", ""] {
            let engine = engine_of(&format!("@@ic-egress@@\n{torn}"));
            assert!(matches!(engine.table, Table::Unknown), "{torn}");
        }
    }

    #[test]
    fn a_sandbox_event_settles_it_and_any_other_container_settles_every_fenced_one() {
        let name_of = |id: &str| match id {
            "c0ffee" => Some("/intentic-sandbox-work".to_string()),
            "beef" => Some("/proj-db-1".to_string()),
            _ => None,
        };
        let line = |value: Value| value.to_string();
        let start = line(
            json!({ "Type": "container", "Action": "start", "Actor": { "Attributes": { "name": "intentic-sandbox-work" } } }),
        );
        assert_eq!(
            event_of(&start, &name_of),
            Some(Event::Sandbox("work".into()))
        );
        let joined = line(
            json!({ "Type": "network", "Action": "connect", "Actor": { "Attributes": { "container": "c0ffee", "name": "proj_default" } } }),
        );
        assert_eq!(
            event_of(&joined, &name_of),
            Some(Event::Sandbox("work".into()))
        );
        // A sibling joining or leaving, or one already gone, changes the exclusions of whoever shares its network.
        let sibling = line(
            json!({ "Type": "network", "Action": "connect", "Actor": { "Attributes": { "container": "beef" } } }),
        );
        assert_eq!(event_of(&sibling, &name_of), Some(Event::Other));
        let gone = line(
            json!({ "Type": "network", "Action": "disconnect", "Actor": { "Attributes": { "container": "dead" } } }),
        );
        assert_eq!(event_of(&gone, &name_of), Some(Event::Other));
        let postgres = line(
            json!({ "Type": "container", "Action": "start", "Actor": { "Attributes": { "name": "postgres" } } }),
        );
        assert_eq!(event_of(&postgres, &name_of), Some(Event::Other));
        // A parked copy is its sandbox; a tunnel and an event the fence does not follow are nothing.
        let parked = line(
            json!({ "Type": "container", "Action": "start", "Actor": { "Attributes": { "name": "intentic-sandbox-work.previous" } } }),
        );
        assert_eq!(
            event_of(&parked, &name_of),
            Some(Event::Sandbox("work".into()))
        );
        let tunnel = line(
            json!({ "Type": "container", "Action": "start", "Actor": { "Attributes": { "name": "intentic-sandbox-tunnel-work" } } }),
        );
        assert_eq!(event_of(&tunnel, &name_of), Some(Event::Other));
        let died = line(
            json!({ "Type": "container", "Action": "die", "Actor": { "Attributes": { "name": "intentic-sandbox-work" } } }),
        );
        assert_eq!(event_of(&died, &name_of), None);

        let fenced = vec!["work".to_string(), "lab".to_string()];
        assert_eq!(
            to_settle(&[Event::Sandbox("new".into())], &fenced),
            vec!["new".to_string()]
        );
        assert_eq!(
            to_settle(
                &[Event::Sandbox("lab".into()), Event::Other, Event::Other],
                &fenced
            ),
            vec!["lab".to_string(), "work".to_string()]
        );
        assert!(to_settle(&[], &fenced).is_empty());
    }

    #[test]
    fn the_followers_helper_is_kept_reused_while_it_runs_and_replaced_otherwise() {
        assert_eq!(keep(None, "sha256:a"), Keep::Create);
        assert_eq!(keep(Some((true, "sha256:a")), "sha256:a"), Keep::Reuse);
        assert_eq!(keep(Some((false, "sha256:a")), "sha256:a"), Keep::Replace);
        assert_eq!(keep(Some((true, "sha256:old")), "sha256:a"), Keep::Replace);
        // One per side of the computer, the same name every time it starts there.
        assert_eq!(kept_name("windows"), kept_name("windows"));
        assert_ne!(kept_name("windows"), kept_name("linux/archlinux"));
        assert!(kept_name("windows").starts_with("intentic-egress-follow-"));
        let args = kept_args("intentic-egress-follow-x", "sha256:a", "windows").join(" ");
        assert!(args.starts_with("run -d --name intentic-egress-follow-x --restart no --network host --cap-drop ALL --cap-add NET_ADMIN"));
        assert!(args.contains("--pull never"));
        assert!(args
            .contains("--label dev.intentic.kind=egress-helper --label dev.intentic.side=windows"));
        assert!(args.ends_with("--entrypoint sleep sha256:a infinity"));
        // An exec refused because the helper went away starts it again; nft's own refusal does not.
        assert!(helper_gone(
            "Error response from daemon: No such container: intentic-egress-follow-x"
        ));
        assert!(helper_gone(
            "Error response from daemon: container abc is not running"
        ));
        assert!(!helper_gone("Error: syntax error, unexpected newline"));
        // A restart that races docker's removal of the old helper waits; any other refusal does not.
        assert!(name_still_taken(
            "docker: Error response from daemon: Conflict. The container name \"/intentic-egress-follow-caf90169ee\" is already in use by container \"ba9fd2df\". You have to remove (or rename) that container to be able to reuse that name."
        ));
        assert!(name_still_taken(
            "Error response from daemon: removal of container ba9fd2df is already in progress"
        ));
        assert!(!name_still_taken(
            "Error response from daemon: No such image: sha256:0123"
        ));
    }

    #[test]
    fn the_status_reads_as_a_sentence() {
        assert_eq!(
            sentence(&json!({ "effectiveProfile": "open", "state": "off" })),
            "open, nothing fenced."
        );
        assert_eq!(
            sentence(
                &json!({ "effectiveProfile": "internet-only", "state": "enforced", "advisory": true })
            ),
            "internet-only, enforced (advisory: it runs privileged, as the host's root)."
        );
    }
}
