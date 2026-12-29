use std::collections::BTreeMap;
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::time::Duration;

use serde_json::{json, Value};

use super::idle::{self, Reading};
use super::meet::{self, Search, Ways};
use super::stream::{Section, Tally};
use super::warm::{self, SourceHands};
use super::wire::{self, Keys, Kind, MoveKey, Session};
use super::{
    arrival, free_helper, helper_gone, here_target, say, stream, take_back, update, Manifest, Plan,
    PlanVolume, VERSION,
};
use crate::docker::{self, Presence, Target};
use crate::engine::moves;
use crate::logfile::Log;
use crate::sandbox::at_rest;
use crate::sandbox::power::{self, Power};
use crate::sandbox::{container_of, is_slug, lock, now_ms, MOVED_SUFFIX, TUNNEL_PREFIX};
use crate::util::{bail, sha256_hex, Fail, Result};

/* THE SOURCE'S HALF (`ic sandbox move-out`): plan, then, once the owner said yes and the target is ready, send. The
sandbox keeps running through the planning and through the target's whole preparation; it is stopped (held, as
`ic sandbox stop` holds it) only once the target has proved who it is and said it is ready to receive, and on a warm
move (warm.rs) only once every volume is across and, with `--when-idle`, no turn runs. */

/// How long a connection to a listener of this computer's own may take.
const DIAL: Duration = Duration::from_secs(5);
/// How long the target may take to make, start and reach the sandbox after the last byte.
const VERDICT_WAIT: Duration = Duration::from_secs(45 * 60);

pub struct OutArgs {
    pub slug: String,
    pub move_id: String,
    pub plan_only: bool,
    pub peer: Option<String>,
    pub connect: Vec<String>,
    pub listen: bool,
    /// Hold the stop until the sandbox's heartbeat says no turn runs (a warm move's; a cold one stops at once).
    pub when_idle: bool,
}

pub fn run(args: OutArgs) -> Result<()> {
    super::check_move_id(&args.move_id)?;
    if !is_slug(&args.slug) {
        bail!("{}", crate::sandbox::missing(&args.slug));
    }
    docker::require_daemon()?;
    super::recover();
    let log = Log::create_named("move", &format!("move-out-{}", args.slug))?;
    if args.plan_only {
        let (plan, _) = build_plan(&args.slug, true, &log)?;
        say(&args.slug, "plan", json!({ "plan": plan }));
        return Ok(());
    }
    if args.peer.as_deref().is_some_and(wire::is_classical_key) {
        bail!("{} {} was not touched.", wire::CLASSICAL_PEER, args.slug);
    }
    let Some(peer) = args.peer.as_deref().and_then(wire::decode_key) else {
        bail!("name the target's key with --peer: it is what proves the computer this sandbox goes to.");
    };
    send(&args, &peer, &log)
}

/* ——— The plan. ——— */

/// What would move. `measure` sizes the volumes, reads the reach probe and looks for the recipe that makes the image
/// (minutes on a big sandbox); without it the plan is only what the stream is checked against.
pub fn build_plan(slug: &str, measure: bool, log: &Log) -> Result<(Plan, Value)> {
    plan_with(slug, measure, measure, log)
}

/// The plan a backup carries as the sandbox's definition (from_backup.rs): no volume measured (the backup reads them
/// anyway), but the recipe found, since a restore far from any registry makes the image from it.
pub fn plan_for_backup(slug: &str, log: &Log) -> Result<(Plan, Value)> {
    plan_with(slug, false, true, log)
}

fn plan_with(slug: &str, measure: bool, recipe_wanted: bool, log: &Log) -> Result<(Plan, Value)> {
    let on = here_target();
    let container = container_of(slug);
    must_be_here(slug, &container)?;
    let mut inspect = moves::inspect_on(&on, &container)?;
    // Its env cut down to what its run line gave it, with the shape in force: what its image sets is the image's to set
    // again, and never this computer's word.
    let image_id = inspect["Image"].as_str().unwrap_or_default().to_string();
    let mut env = moves::given_beside(&on, &inspect, &image_id)?;
    if let Some(live) = crate::sandbox::containment::live_override_on(&on, &container) {
        env = live.written_into(&env);
    }
    inspect["Config"]["Env"] = json!(env);
    let Some(image) = moves::env_value(&env, "SANDBOX_IMAGE") else {
        bail!("{slug} predates the run contract, so it cannot be made again on another computer — run `ic sandbox update {slug}` once, then move it.");
    };
    let base_image = moves::env_value(&env, "SANDBOX_BASE_IMAGE").unwrap_or_else(|| image.clone());
    if mounts_at(&inspect, at_rest::PREVIOUS_KEY_MOUNT) {
        bail!("{slug} is in the middle of an at-rest key rotation. Restart it through ic once (`ic sandbox restart {slug}`) so the rotation finishes, then move it.");
    }
    let key_id = key_bytes(&container, &inspect)?.and_then(|bytes| at_rest::key_id_of(&bytes));
    let mut volumes = Vec::new();
    for (name, destination) in moves::named_volumes(&inspect) {
        let docker_data = destination == moves::DOCKER_DATA;
        let bytes = if measure {
            moves::volume_bytes(&on, &name, &image).unwrap_or(0)
        } else {
            0
        };
        volumes.push(PlanVolume {
            labels: volume_labels(&on, &name),
            name,
            destination,
            docker_data,
            bytes,
        });
    }
    let base_digest = moves::repo_digest(&on, &base_image);
    let image_digest = if image == base_image {
        base_digest.clone()
    } else {
        moves::repo_digest(&on, &image)
    };
    let recipe = if recipe_wanted && image != base_image && image_digest.is_none() {
        find_recipe(&container, slug, &image, &base_image, log)
    } else {
        None
    };
    let carry_image = needs_carrying(
        &image,
        &base_image,
        base_digest.is_some(),
        image_digest.is_some(),
        recipe.is_some(),
    );
    let mut bytes: u64 = volumes.iter().map(|volume| volume.bytes).sum();
    if measure && carry_image {
        bytes += moves::image_bytes(&on, &image).unwrap_or(0);
    }
    let running = inspect["State"]["Running"].as_bool() == Some(true);
    let reachable = measure
        && running
        && crate::health::reach_state(&container).as_deref() == Some("reachable");
    let plan = Plan {
        v: VERSION,
        slug: slug.to_string(),
        image,
        base_image,
        base_digest,
        image_digest,
        recipe,
        carry_image,
        volumes,
        bytes,
        running,
        key_id,
        backup_key: crate::sandbox::backup::key_path(slug).is_file(),
        reachable,
        ic_version: crate::VERSION.to_string(),
        from: crate::sandbox::connect::machine_label(),
        arch: super::engine_arch(&on),
    };
    log.line(&format!(
        "plan: {}",
        serde_json::to_string(&plan).unwrap_or_default()
    ));
    Ok((plan, inspect))
}

/// Fails when the sandbox has no container here, and when docker does not say whether it has.
fn must_be_here(slug: &str, container: &str) -> Result<()> {
    match docker::container_presence(container) {
        Presence::Exists => Ok(()),
        Presence::Absent => bail!("{}", crate::sandbox::missing(slug)),
        Presence::Unknown(why) => bail!("could not look for {container}: {why}"),
    }
}

fn mounts_at(inspect: &Value, destination: &str) -> bool {
    inspect["Mounts"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|mount| mount["Destination"] == destination)
}

/// Whether the image must ride inside the stream: no registry holds it and no recipe makes it. Pure.
pub fn needs_carrying(
    image: &str,
    base: &str,
    base_pulled: bool,
    image_pulled: bool,
    recipe: bool,
) -> bool {
    if image == base {
        !base_pulled
    } else {
        !image_pulled && !(recipe && base_pulled)
    }
}

/// The 12 hex digits an overlay build's tag names (`intentic-sandbox-env-<slug>:<hash12>`, recreate.rs). Pure.
pub fn overlay_tag_hash(image: &str) -> Option<&str> {
    let (name, tag) = image.rsplit_once(':')?;
    (name.starts_with("intentic-sandbox-env-")
        && tag.len() == 12
        && tag.chars().all(|c| c.is_ascii_hexdigit()))
    .then_some(tag)
}

/// The first of `candidates` whose hash the image's tag names: the recipe that built it. Pure.
pub fn recipe_for(image: &str, candidates: &[String]) -> Option<String> {
    let wanted = overlay_tag_hash(image)?;
    candidates
        .iter()
        .find(|content| !content.is_empty() && sha256_hex(content.as_bytes()).starts_with(wanted))
        .cloned()
}

/// The recipe that built the running overlay: the approved file as it is, or as the base's composer composes it (what
/// an update builds, composition.rs). None when neither hashes to the image's tag: the image is then carried.
fn find_recipe(container: &str, slug: &str, image: &str, base: &str, log: &Log) -> Option<String> {
    overlay_tag_hash(image)?;
    let dir = tempfile::tempdir().ok()?;
    let path = dir.path().join("approved.Dockerfile");
    crate::sandbox::recreate::stage_overlay(container, &path).ok()?;
    let approved = std::fs::read_to_string(&path).ok()?;
    if let Some(found) = recipe_for(image, std::slice::from_ref(&approved)) {
        return Some(found);
    }
    let composed =
        crate::sandbox::composition::for_target(container, slug, base, base, &approved, &[], log);
    recipe_for(image, &[composed.content])
}

fn volume_labels(on: &Target, volume: &str) -> BTreeMap<String, String> {
    docker::capture_on(
        on,
        &["volume", "inspect", "--format", "{{json .Labels}}", volume],
        docker::READ_LIMIT,
    )
    .ok()
    .and_then(|ran| serde_json::from_str::<BTreeMap<String, String>>(ran.stdout.trim()).ok())
    .unwrap_or_default()
}

/// The at-rest key the container mounts, read through docker so its spelling on this engine's host does not matter.
fn key_bytes(container: &str, inspect: &Value) -> Result<Option<Vec<u8>>> {
    if !mounts_at(inspect, at_rest::KEY_MOUNT) {
        return Ok(None);
    }
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("key");
    if let Some(reason) = docker::cp_out(container, at_rest::KEY_MOUNT, &path) {
        bail!("could not read the at-rest key {container} mounts: {reason}. Nothing was moved.");
    }
    Ok(Some(std::fs::read(&path)?))
}

/// The key its backups are sealed with, when this computer keeps one.
fn backup_key(slug: &str) -> Result<Option<Vec<u8>>> {
    let path = crate::sandbox::backup::key_path(slug);
    if !path.is_file() {
        return Ok(None);
    }
    std::fs::read(&path)
        .map(Some)
        .map_err(|err| Fail(format!("could not read {}: {err}", path.display())))
}

/* ——— Sending. ——— */

/// The next connection within `limit`, or None. A thread of its own blocks in `accept`, so a connection is taken the
/// moment it arrives; at the limit, a connection this side makes to the listener wakes that accept and is dropped, which
/// leaves the listener free for the next call.
pub fn accept_within(listener: &TcpListener, limit: Duration) -> Result<Option<TcpStream>> {
    listener.set_nonblocking(false)?;
    let waiter = listener.try_clone()?;
    let (took, take) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = took.send(waiter.accept());
    });
    let accepted = match take.recv_timeout(limit) {
        Ok(accepted) => accepted,
        Err(_) => {
            let wake = TcpStream::connect_timeout(&wake_address(listener.local_addr()?), DIAL);
            let Ok(accepted) = take.recv_timeout(DIAL) else {
                return Ok(None);
            };
            match (&accepted, &wake) {
                (Ok((_, peer)), Ok(wake)) if wake.local_addr().ok() == Some(*peer) => {
                    return Ok(None)
                }
                // A connection beat the wake to the accept: it is the one asked for.
                _ => accepted,
            }
        }
    };
    let (stream, _) =
        accepted.map_err(|error| Fail(format!("could not take the connection: {error}")))?;
    stream.set_nonblocking(false)?;
    Ok(Some(stream))
}

/// Where this side reaches its own listener: its address, or the loopback of its family when it listens on all of them.
pub(super) fn wake_address(local: SocketAddr) -> SocketAddr {
    use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
    let ip = match local.ip() {
        IpAddr::V4(ip) if ip.is_unspecified() => IpAddr::V4(Ipv4Addr::LOCALHOST),
        IpAddr::V6(ip) if ip.is_unspecified() => IpAddr::V6(Ipv6Addr::LOCALHOST),
        ip => ip,
    };
    SocketAddr::new(ip, local.port())
}

/// The target's verdict on what it received.
#[derive(Debug, PartialEq)]
pub enum Verdict {
    Up { host: String },
    Failed(String),
}

pub fn verdict_of(payload: &[u8]) -> Verdict {
    let value: Value = serde_json::from_slice(payload).unwrap_or(Value::Null);
    if value["ok"].as_bool() == Some(true) {
        Verdict::Up {
            host: value["host"]
                .as_str()
                .unwrap_or("the other computer")
                .to_string(),
        }
    } else {
        Verdict::Failed(
            value["reason"]
                .as_str()
                .unwrap_or("the other computer did not say why")
                .to_string(),
        )
    }
}

/// What became of what was sent.
#[derive(Debug, PartialEq)]
enum Sent {
    /// The target said what became of the sandbox.
    Told(Verdict),
    /// It was not all sent, so the target cannot have made anything of it.
    Short(String),
    /// It was all sent, and nothing was heard: the sandbox may be up there.
    Unheard(String),
}

/// How far a move got on this side.
#[derive(Default)]
struct Progress {
    /// The sandbox ran when the move began.
    was_running: bool,
    /// It was stopped, or was about to be.
    stopped: bool,
    /// How much its volumes hold.
    held: u64,
}

pub(super) fn send(args: &OutArgs, peer: &MoveKey, log: &Log) -> Result<()> {
    let slug = &args.slug;
    let keys = Keys::generate()?;
    // First, before anything else: the daemon hands this to the target, which checks it on the greeting.
    say(
        slug,
        "key",
        json!({ "publicKey": wire::encode_key(&keys.public) }),
    );
    let container = container_of(slug);
    must_be_here(slug, &container)?;
    let ways = Ways {
        slug,
        connect: &args.connect,
        relay: args.listen,
    };
    let opening = wire::open(keys, peer, &args.move_id)?;
    let (mut connection, mut session) =
        meet::reach(&ways, opening, &args.move_id, Search::default()).map_err(|why| match why {
            Some(why) => Fail(why),
            None => {
                say(slug, "unreachable", json!({}));
                Fail(format!(
                    "the other computer could not be reached, directly or through the relay. {slug} was not touched."
                ))
            }
        })?;
    let (kind, ready) = session.receive.next(&mut connection)?;
    if kind != Kind::Ack {
        bail!("the other computer did not say it was ready. {slug} was not touched.");
    }
    let ready: Value = serde_json::from_slice(&ready).unwrap_or(Value::Null);
    connection.set_write_timeout(Some(moves::STALL))?;
    connection.set_read_timeout(Some(moves::STALL))?;

    // Held from here to the end, warm passes and the wait for idle included: nothing else of ic's recreates, updates or
    // sleeps the sandbox under the copy.
    let _held = lock::hold_for_person(slug)?;
    // Copied as one that is stopped, a sandbox that runs would lose what it writes meanwhile.
    let was_running = match docker::container_read(&container, "{{.State.Running}}") {
        Ok(Some(said)) => said.trim() == "true",
        Ok(None) => bail!("{}", crate::sandbox::missing(slug)),
        Err(why) => bail!("could not look for {container}: {why}"),
    };
    super::begin(&args.move_id, slug, "source")?;
    update(&args.move_id, |attempt| attempt.was_running = was_running)?;
    let mut went = Progress {
        was_running,
        ..Progress::default()
    };
    let beating = super::beat(&args.move_id);
    let sent = send_whole(&mut session, &mut connection, args, &ready, &mut went, log);
    drop(beating);
    match sent {
        Sent::Told(Verdict::Up { host }) => {
            moved_to(&host, slug, &args.move_id, went.held);
            Ok(())
        }
        Sent::Told(Verdict::Failed(why)) => {
            take_back(slug);
            Err(not_moved(args, &why, &went))
        }
        Sent::Short(why) => {
            // It then fails for this reason rather than for a connection that stopped.
            if warm::offer_of(&ready).warm {
                warm::abort(&mut session.send, &mut connection, &why);
            }
            Err(not_moved(args, &why, &went))
        }
        Sent::Unheard(why) => {
            take_back(slug);
            let _ = super::finish(&args.move_id);
            say(slug, "failed", json!({ "reason": why, "ambiguous": true }));
            bail!(
                "everything was sent, and then the connection broke before the other computer said whether {slug} came up there ({why}). \
                 {slug} stays stopped here so two copies never run: look on the other computer, and if it is not there, \
                 `ic sandbox start {slug}` brings it back here."
            )
        }
    }
}

/// Sends the sandbox and hears what became of it.
fn send_whole(
    session: &mut Session,
    connection: &mut TcpStream,
    args: &OutArgs,
    ready: &Value,
    went: &mut Progress,
    log: &Log,
) -> Sent {
    if let Err(Fail(why)) = send_all(session, connection, args, ready, went, log) {
        return Sent::Short(last_word(session, connection).unwrap_or(why));
    }
    // Written down before the end is sent: from then on the target may have it whole.
    if let Err(Fail(why)) = update(&args.move_id, |attempt| attempt.awaiting_verdict = true) {
        return Sent::Short(why);
    }
    if let Err(Fail(why)) = session.send.end(connection) {
        // The last record did not leave this computer whole, so nothing can come of it there.
        let _ = update(&args.move_id, |attempt| attempt.awaiting_verdict = false);
        return Sent::Short(last_word(session, connection).unwrap_or(why));
    }
    say(&args.slug, "verdict", json!({}));
    let heard = connection
        .set_read_timeout(Some(VERDICT_WAIT))
        .map_err(Fail::from)
        .and_then(|()| session.receive.next(connection));
    match heard {
        Ok((Kind::Verdict, payload)) => {
            let verdict = verdict_of(&payload);
            if let Verdict::Up { host } = &verdict {
                // Should this run end here, the next one sets the copy aside.
                let noted = update(&args.move_id, |attempt| {
                    attempt.to = Some(host.clone());
                    attempt.held = Some(went.held);
                });
                if let Err(Fail(why)) = noted {
                    crate::ui::warn(&why);
                }
            }
            let _ = session.send.send(connection, Kind::Ack, b"{}");
            let _ = session.send.end(connection);
            Sent::Told(verdict)
        }
        Ok(_) => Sent::Unheard("the other computer answered out of turn.".into()),
        Err(Fail(why)) => Sent::Unheard(why),
    }
}

/// What a target that has gone gave as its reason. Nothing is due from it while it is being sent to.
fn last_word(session: &mut Session, connection: &mut TcpStream) -> Option<String> {
    connection.set_nonblocking(true).ok()?;
    let waits = matches!(connection.peek(&mut [0u8; 1]), Ok(1));
    connection.set_nonblocking(false).ok()?;
    if !waits {
        return None;
    }
    connection.set_read_timeout(Some(DIAL)).ok()?;
    match session.receive.next(connection) {
        Ok((Kind::Verdict, payload)) => match verdict_of(&payload) {
            Verdict::Failed(why) => Some(why),
            Verdict::Up { .. } => None,
        },
        _ => None,
    }
}

/// Everything but the end.
fn send_all(
    session: &mut Session,
    connection: &mut TcpStream,
    args: &OutArgs,
    ready: &Value,
    went: &mut Progress,
    log: &Log,
) -> Result<()> {
    let slug = &args.slug;
    let asked = Asked {
        image: ready["needImage"].as_bool() == Some(true),
        // The target runs another processor: the Nix store stays here and is rebuilt there (mod.rs, "THE NIX STORE…").
        fresh_nix: ready["freshNix"].as_bool() == Some(true),
    };
    // Written down before the sandbox is stopped, so that a run cut off in between is found out.
    let mut stopping = {
        let stopped = &mut went.stopped;
        move || -> Result<()> {
            update(&args.move_id, |attempt| attempt.stopped = true)?;
            *stopped = true;
            Ok(())
        }
    };
    // A target that offers the warm move: copied while it runs (mod.rs, "THE WARM MOVE"); otherwise the cold move.
    let offer = warm::offer_of(ready);
    if !offer.warm {
        if args.when_idle {
            crate::ui::note("the other computer's ic copies only with the sandbox stopped, so this move stops it now rather than when it is idle.");
        }
        if went.was_running {
            say(slug, "stopping", json!({}));
            stopping()?;
            power::run(Power::Stop, Some(slug.clone()))?;
        }
        let (plan, inspect) = build_plan(slug, false, log)?;
        went.held = send_cold(
            session,
            connection,
            &args.move_id,
            &plan,
            inspect,
            asked,
            log,
        )?;
        return Ok(());
    }
    let (plan, inspect) = build_plan(slug, false, log)?;
    let arrived = arrival::load(slug);
    let kept = arrival::dir(slug);
    let base = arrival::usable(
        offer.base_move.as_deref(),
        &offer.base,
        arrived.as_ref(),
        |volume| {
            plan.volumes.iter().any(|v| v.name == volume)
                && !(asked.fresh_nix && super::is_nix_store(slug, volume))
        },
        |volume| arrival::index(&kept, volume).is_file(),
    );
    if !base.is_empty() {
        say(slug, "base", json!({ "volumes": base.len() }));
    }
    let going = warm::Going {
        move_id: args.move_id.clone(),
        record: std::fs::read_to_string(crate::record::record_path(slug)).ok(),
        plan,
        inspect,
        image: asked.image,
        fresh_nix: asked.fresh_nix,
        base: base
            .into_iter()
            .map(|volume| {
                let index = arrival::index(&kept, &volume);
                (volume, index)
            })
            .collect(),
        when_idle: args.when_idle,
        running: went.was_running,
    };
    let mut hands = DockerSource {
        slug: slug.clone(),
        container: container_of(slug),
        on: here_target(),
        image: going.plan.image.clone(),
        inspect: going.inspect.clone(),
        log,
    };
    went.held = warm::send(
        &mut session.send,
        connection,
        going,
        &mut hands,
        &mut stopping,
        idle::POLICY,
        &mut idle::RealClock::start(),
        log,
    )?
    .bytes;
    Ok(())
}

/// It is up there: the copy here is set aside.
fn moved_to(host: &str, slug: &str, move_id: &str, held: u64) {
    if let Err(Fail(why)) = park(slug, host, move_id, held) {
        // The entry stays, and the next run of ic's sets it aside.
        crate::ui::warn(&format!(
            "{slug} runs on {host}, and the copy here is stopped but not set aside yet: {why} `ic sandbox tidy` does that."
        ));
        say(slug, "moved", json!({ "to": host }));
        return;
    }
    let _ = super::finish(move_id);
    say(slug, "moved", json!({ "to": host }));
    crate::ui::done(&format!(
        "{slug} now runs on {host}. This computer keeps its stopped copy as {}{MOVED_SUFFIX} for {} days.",
        container_of(slug),
        moves::KEEP_DAYS
    ));
}

/// Nothing is there, so the sandbox comes back here as it was.
fn not_moved(args: &OutArgs, why: &str, went: &Progress) -> Fail {
    let slug = &args.slug;
    let started = if went.stopped {
        power::run(Power::Start, Some(slug.clone()))
    } else {
        Ok(())
    };
    let back = match started {
        Err(Fail(again)) => {
            // The entry stays, and the next run of ic's starts it.
            crate::ui::warn(&format!("could not start {slug} again: {again}"));
            format!("It is stopped on this computer: start it with `ic sandbox start {slug}`.")
        }
        Ok(()) => {
            let _ = super::finish(&args.move_id);
            if went.stopped || !went.was_running {
                "It is back as it was on this computer.".to_string()
            } else {
                "It kept running here throughout.".to_string()
            }
        }
    };
    say(slug, "failed", json!({ "reason": why }));
    Fail(format!("{slug} was not moved: {why} {back}"))
}

/// The source's warm move as it touches this computer: helpers on this machine's docker.
struct DockerSource<'a> {
    slug: String,
    container: String,
    on: Target,
    /// The image the sandbox runs, every helper's (GNU tar and find, as the cold move's).
    image: String,
    inspect: Value,
    log: &'a Log,
}

impl SourceHands for DockerSource<'_> {
    fn look(&mut self, volume: &PlanVolume, out: &std::path::Path, strict: bool) -> Result<()> {
        let name = free_helper(&self.on, &self.slug, "look");
        let args = warm::look_args(&name, &volume.name, volume.docker_data, &self.image);
        let refs: Vec<&str> = args.iter().map(String::as_str).collect();
        let looked = stream::capture_to(
            moves::archive_command(&self.on, &refs),
            None,
            out,
            warm::LOOK_LIMIT,
        );
        helper_gone(&self.on, &name);
        let (code, said) = looked?;
        warm::look_outcome(code, strict, &said, &volume.name)
    }

    fn reader(&mut self, volume: &PlanVolume, live: bool) -> std::process::Command {
        let name = free_helper(&self.on, &self.slug, "read");
        let args = warm::look_tar_args(&name, &volume.name, volume.docker_data, &self.image, live);
        let refs: Vec<&str> = args.iter().map(String::as_str).collect();
        moves::archive_command(&self.on, &refs)
    }

    fn reader_gone(&mut self) {
        helper_gone(&self.on, &moves::helper_name(&self.slug, "read"));
    }

    fn image(&mut self, image: &str) -> (std::process::Command, u64) {
        (
            moves::archive_command(&self.on, &["save", image]),
            moves::image_bytes(&self.on, image).unwrap_or(0),
        )
    }

    fn idle(&mut self) -> Reading {
        idle::read(&self.container)
    }

    fn stop(&mut self) -> Result<()> {
        power::run(Power::Stop, Some(self.slug.clone()))
    }

    fn stopped(&mut self) -> Result<(Plan, Value, Option<String>)> {
        let (plan, inspect) = build_plan(&self.slug, false, self.log)?;
        self.inspect = inspect.clone();
        let record = std::fs::read_to_string(crate::record::record_path(&self.slug)).ok();
        Ok((plan, inspect, record))
    }

    fn keys(&mut self) -> Result<Vec<Vec<u8>>> {
        let mut keys = Vec::new();
        if let Some(key) = key_bytes(&self.container, &self.inspect)? {
            keys.push([&[1u8][..], &key].concat());
        }
        if let Some(key) = backup_key(&self.slug)? {
            keys.push([&[2u8][..], &key].concat());
        }
        Ok(keys)
    }
}

/// What the target's go-ahead asked of the stream.
#[derive(Clone, Copy)]
struct Asked {
    /// The image rides along: the target could not make it.
    image: bool,
    /// The Nix store stays here.
    fresh_nix: bool,
}

/// Everything after the go-ahead on a cold move but its end: the manifest, the keys, the image when asked, each volume.
/// Answers the bytes the volumes hold.
fn send_cold(
    session: &mut Session,
    connection: &mut TcpStream,
    move_id: &str,
    plan: &Plan,
    inspect: Value,
    asked: Asked,
    log: &Log,
) -> Result<u64> {
    let slug = &plan.slug;
    let on = here_target();
    let at_rest = key_bytes(&container_of(slug), &inspect)?;
    let manifest = Manifest {
        v: VERSION,
        move_id: move_id.to_string(),
        plan: plan.clone(),
        inspect,
        record: std::fs::read_to_string(crate::record::record_path(slug)).ok(),
        warm: None,
    };
    session.send.send(
        connection,
        Kind::Manifest,
        serde_json::to_string(&manifest)?.as_bytes(),
    )?;
    say(slug, "keys", json!({}));
    if let Some(key) = at_rest {
        session
            .send
            .send(connection, Kind::Key, &[&[1u8][..], &key].concat())?;
    }
    if let Some(key) = backup_key(slug)? {
        session
            .send
            .send(connection, Kind::Key, &[&[2u8][..], &key].concat())?;
    }
    let image_total = if asked.image {
        moves::image_bytes(&on, &plan.image).unwrap_or(0)
    } else {
        0
    };
    let sent_volumes: Vec<&PlanVolume> = plan
        .volumes
        .iter()
        .filter(|volume| {
            let stays = asked.fresh_nix && super::is_nix_store(slug, &volume.name);
            if stays {
                log.line(&format!(
                    "{}: left here, the other computer runs another processor and rebuilds it",
                    volume.name
                ));
            }
            !stays
        })
        .collect();
    let totals: Vec<u64> = sent_volumes
        .iter()
        .map(|volume| moves::volume_bytes(&on, &volume.name, &plan.image).unwrap_or(0))
        .collect();
    let held: u64 = totals.iter().sum();
    let mut tally = Tally::new(slug, "sending", image_total + held);
    // The image first, when it rides along: the volumes' helpers on the other side run from it.
    if asked.image {
        say(
            slug,
            "image",
            json!({ "image": plan.image, "done": 0, "total": image_total }),
        );
        stream::send(
            &mut session.send,
            connection,
            Section {
                begin: json!({ "kind": "image", "name": plan.image }),
                command: moves::archive_command(&on, &["save", &plan.image]),
                input: None,
                finish: json!({}),
                live: false,
            },
            &mut tally,
        )?;
    }
    for (volume, total) in sent_volumes.into_iter().zip(totals) {
        say(
            slug,
            "volume",
            json!({ "volume": volume.name, "done": 0, "total": total }),
        );
        let (files, hash) = moves::manifest(&on, &volume.name, &plan.image, volume.docker_data)?;
        let reading = free_helper(&on, slug, "read");
        let args = tar_out_args(&reading, &volume.name, volume.docker_data, &plan.image);
        let refs: Vec<&str> = args.iter().map(String::as_str).collect();
        let sent = stream::send(
            &mut session.send,
            connection,
            Section {
                begin: json!({ "kind": "volume", "name": volume.name }),
                command: moves::archive_command(&on, &refs),
                input: None,
                finish: json!({ "files": files, "hash": hash }),
                live: false,
            },
            &mut tally,
        );
        helper_gone(&on, &reading);
        let sent =
            sent.map_err(|Fail(reason)| Fail(format!("copying {}: {reason}", volume.name)))?;
        log.line(&format!("{}: {sent} bytes, {files} files", volume.name));
    }
    Ok(held)
}

/// The helper that reads a volume as a tar onto its stdout (engine/moves.rs's `copy_volume`, reading end). Pure.
pub fn tar_out_args(name: &str, volume: &str, docker_data: bool, helper: &str) -> Vec<String> {
    let mut args: Vec<String> = [
        "run",
        "--rm",
        "--name",
        name,
        "--network",
        "none",
        "--log-driver",
        "none",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    if docker_data {
        args.push("--cap-add=SYS_ADMIN".into());
    }
    args.extend([
        "-v".into(),
        format!("{volume}:/from:ro"),
        "--entrypoint".into(),
        "tar".into(),
        helper.into(),
    ]);
    args.extend(moves::TAR_OUT.iter().map(|s| s.to_string()));
    args
}

/// The target is up: this computer's copy is set aside as `.moved`, recorded for engine/moves.rs's cleanup with the
/// move that left it (what a move back matches), the owner's name for it and what it holds (`ic sandbox moved`). Done
/// again after a run that was cut off, it picks up where that one stopped.
pub(super) fn park(slug: &str, host: &str, move_id: &str, bytes: u64) -> Result<()> {
    let container = container_of(slug);
    // Read before the rename, off the container's history volume.
    let name = crate::sandbox::loopback::display_names(&[slug.to_string()])
        .pop()
        .and_then(|(_, name)| name);
    let mut containers = Vec::new();
    for one in [container.clone(), format!("{TUNNEL_PREFIX}{slug}")] {
        let aside = format!("{one}{MOVED_SUFFIX}");
        match docker::container_presence(&one) {
            Presence::Exists => {
                docker::quiet(&["stop", "-t", "30", &one]);
                docker::quiet(&["rm", "-f", &aside]);
                let ran = docker::capture_bounded(&["rename", &one, &aside], docker::READ_LIMIT)?;
                if ran.code != Some(0) {
                    bail!(
                        "could not set {one} aside as {aside}: {}",
                        moves::last_words(&ran.stderr)
                    );
                }
                containers.push(aside);
            }
            Presence::Absent => {
                if docker::container_presence(&aside).exists() {
                    containers.push(aside);
                }
            }
            Presence::Unknown(why) => bail!("could not set {one} aside: {why}"),
        }
    }
    let aside = format!("{container}{MOVED_SUFFIX}");
    let mounts = match docker::container_read(&aside, "{{json .Mounts}}") {
        Ok(said) => said
            .and_then(|mounts| serde_json::from_str::<Value>(&mounts).ok())
            .unwrap_or(Value::Null),
        // The cleanup knows the copy's volumes from this record alone.
        Err(why) => bail!("could not read what {aside} mounts: {why}"),
    };
    let volumes: Vec<String> = moves::named_volumes(&json!({ "Mounts": mounts }))
        .into_iter()
        .map(|(name, _)| name)
        .collect();
    // The record names a sandbox that no longer runs here: set aside beside it, so nothing here acts on it.
    let record = crate::record::record_path(slug);
    if record.exists() {
        let _ = std::fs::rename(&record, record.with_extension("moved"));
    }
    let now = now_ms();
    moves::update_journal(|journal| {
        journal
            .moved
            .retain(|known| known.move_id.as_deref() != Some(move_id));
        journal.moved.push(moves::Moved {
            slug: slug.to_string(),
            from: moves::DEVICE_FROM.to_string(),
            to: host.to_string(),
            at: now,
            containers,
            volumes,
            images: Vec::new(),
            remove_after: now + moves::KEEP_DAYS * moves::DAY_MS,
            removed: false,
            move_id: Some(move_id.to_string()),
            name,
            bytes: (bytes > 0).then_some(bytes),
        });
    })?;
    // What arrived of it here is no base for anything now: the computer it went to keeps its own arrival.
    arrival::forget(slug);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_image_rides_the_stream_only_when_nothing_else_can_make_it() {
        // A stock sandbox: pulled by digest, or carried when no registry holds it.
        assert!(!needs_carrying("img", "img", true, true, false));
        assert!(needs_carrying("img", "img", false, false, false));
        // An overlay: pulled, built from its recipe on a pulled base, or carried.
        assert!(!needs_carrying("env", "base", true, true, false));
        assert!(!needs_carrying("env", "base", true, false, true));
        assert!(needs_carrying("env", "base", false, false, true));
        assert!(needs_carrying("env", "base", true, false, false));
    }

    #[test]
    fn the_recipe_is_the_one_the_tag_names() {
        let recipe = "FROM ghcr.io/intentic/sandbox:1.0\nRUN true\n".to_string();
        let image = format!(
            "intentic-sandbox-env-s:{}",
            &sha256_hex(recipe.as_bytes())[..12]
        );
        assert_eq!(
            recipe_for(&image, &["FROM x\n".into(), recipe.clone()]),
            Some(recipe.clone())
        );
        assert_eq!(recipe_for(&image, &["FROM x\n".into()]), None);
        assert_eq!(
            recipe_for("intentic-sandbox:dev", std::slice::from_ref(&recipe)),
            None
        );
        assert_eq!(
            overlay_tag_hash("intentic-sandbox-env-s:abcdef012345"),
            Some("abcdef012345")
        );
        assert_eq!(overlay_tag_hash("ghcr.io/intentic/sandbox:stable"), None);
    }

    #[test]
    fn a_verdict_reads_up_or_why_not() {
        assert_eq!(
            verdict_of(br#"{"ok":true,"host":"z440"}"#),
            Verdict::Up {
                host: "z440".into()
            }
        );
        assert_eq!(
            verdict_of(br#"{"ok":false,"reason":"disk full"}"#),
            Verdict::Failed("disk full".into())
        );
        assert!(matches!(verdict_of(b"garbage"), Verdict::Failed(_)));
    }

    #[test]
    fn the_reading_helper_reads_dockers_marks_only_in_docker_data() {
        let plain = tar_out_args("h", "vol", false, "img");
        assert!(!plain.contains(&"--cap-add=SYS_ADMIN".to_string()));
        assert!(plain.contains(&"vol:/from:ro".to_string()));
        assert!(tar_out_args("h", "vol", true, "img").contains(&"--cap-add=SYS_ADMIN".to_string()));
    }

    #[test]
    fn a_listener_that_timed_out_takes_the_next_connection_rather_than_its_own_wake() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        for _ in 0..3 {
            assert!(accept_within(&listener, Duration::from_millis(20))
                .unwrap()
                .is_none());
        }
        let port = listener.local_addr().unwrap().port();
        let dialled = std::thread::spawn(move || {
            let stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
            stream.local_addr().unwrap()
        });
        let taken = accept_within(&listener, Duration::from_secs(10))
            .unwrap()
            .expect("the dialler's connection");
        assert_eq!(taken.peer_addr().unwrap(), dialled.join().unwrap());
    }

    #[test]
    fn a_relay_that_never_comes_times_out() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        assert!(accept_within(&listener, Duration::from_millis(300))
            .unwrap()
            .is_none());
        let port = listener.local_addr().unwrap().port();
        let dialled = std::thread::spawn(move || TcpStream::connect(("127.0.0.1", port)).unwrap());
        assert!(accept_within(&listener, Duration::from_secs(10))
            .unwrap()
            .is_some());
        dialled.join().unwrap();
    }
}
