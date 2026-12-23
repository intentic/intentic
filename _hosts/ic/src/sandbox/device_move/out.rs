use std::collections::BTreeMap;
use std::net::{SocketAddr, TcpListener, TcpStream, ToSocketAddrs};
use std::time::Duration;

use serde_json::{json, Value};

use super::idle::{self, Reading};
use super::stream::{Section, Tally};
use super::warm::{self, SourceHands};
use super::wire::{self, Keys, Kind, MoveKey, Session};
use super::{arrival, here_target, say, stream, update, Manifest, Plan, PlanVolume, VERSION};
use crate::docker::{self, Target};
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

/// How long one direct dial may take before the next address, or the relay, is tried.
const DIAL: Duration = Duration::from_secs(5);
/// How long the relay has to connect once this side listens.
const RELAY_WAIT: Duration = Duration::from_secs(5 * 60);
/// How long the target may take to say it is ready after the greeting (it waits for this side's key to reach it).
const READY_WAIT: Duration = Duration::from_secs(5 * 60);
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
    if !docker::container_exists(&container) {
        bail!("{}", crate::sandbox::missing(slug));
    }
    let inspect = moves::inspect_sandbox_on(&on, &container)?;
    let env = moves::env_of(&inspect);
    let Some(image) = moves::env_value(&env, "SANDBOX_IMAGE") else {
        bail!("{slug} predates the run contract, so it cannot be made again on another computer — run `ic sandbox update {slug}` once, then move it.");
    };
    let base_image = moves::env_value(&env, "SANDBOX_BASE_IMAGE").unwrap_or_else(|| image.clone());
    if docker::mount_source(&container, at_rest::PREVIOUS_KEY_MOUNT).is_some() {
        bail!("{slug} is in the middle of an at-rest key rotation. Restart it through ic once (`ic sandbox restart {slug}`) so the rotation finishes, then move it.");
    }
    let key_id = key_bytes(&container)?.and_then(|bytes| at_rest::key_id_of(&bytes));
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
fn key_bytes(container: &str) -> Result<Option<Vec<u8>>> {
    if docker::mount_source(container, at_rest::KEY_MOUNT).is_none() {
        return Ok(None);
    }
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("key");
    if let Some(reason) = docker::cp_out(container, at_rest::KEY_MOUNT, &path) {
        bail!("could not read the at-rest key {container} mounts: {reason}. Nothing was moved.");
    }
    Ok(Some(std::fs::read(&path)?))
}

/* ——— Sending. ——— */

/// Reach the target: each address it listens on, directly; else listen here for the calling sandbox's relay.
fn dial(slug: &str, connect: &[String], listen: bool) -> Result<TcpStream> {
    for address in connect {
        let Ok(addresses) = address.to_socket_addrs() else {
            continue;
        };
        for address in addresses.collect::<Vec<SocketAddr>>() {
            if let Ok(stream) = TcpStream::connect_timeout(&address, DIAL) {
                say(slug, "connected", json!({ "via": "direct" }));
                return Ok(stream);
            }
        }
    }
    if listen {
        let listener = TcpListener::bind("127.0.0.1:0")?;
        let port = listener.local_addr()?.port();
        say(slug, "listening", json!({ "port": port }));
        if let Some(stream) = accept_within(&listener, RELAY_WAIT)? {
            say(slug, "connected", json!({ "via": "relay" }));
            return Ok(stream);
        }
    }
    say(slug, "unreachable", json!({}));
    bail!("the other computer could not be reached, directly or through the relay. {slug} was not touched.");
}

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
fn wake_address(local: SocketAddr) -> SocketAddr {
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

fn send(args: &OutArgs, peer: &MoveKey, log: &Log) -> Result<()> {
    let slug = &args.slug;
    let keys = Keys::generate()?;
    // First, before anything else: the daemon hands this to the target, which checks it on the greeting.
    say(
        slug,
        "key",
        json!({ "publicKey": wire::encode_key(&keys.public) }),
    );
    let container = container_of(slug);
    if !docker::container_exists(&container) {
        bail!("{}", crate::sandbox::missing(slug));
    }
    let mut connection = dial(slug, &args.connect, args.listen)?;
    connection.set_write_timeout(Some(moves::STALL))?;
    connection.set_read_timeout(Some(READY_WAIT))?;
    let mut session = wire::source_handshake(&mut connection, keys, &args.move_id, peer)?;
    let (kind, ready) = session.receive.next(&mut connection)?;
    if kind != Kind::Ack {
        bail!("the other computer did not say it was ready. {slug} was not touched.");
    }
    let ready: Value = serde_json::from_slice(&ready).unwrap_or(Value::Null);
    let asked = Asked {
        image: ready["needImage"].as_bool() == Some(true),
        // The target runs another processor: the Nix store stays here and is rebuilt there (mod.rs, "THE NIX STORE…").
        fresh_nix: ready["freshNix"].as_bool() == Some(true),
    };
    // A target that offers the warm move: copied while it runs (mod.rs, "THE WARM MOVE"); otherwise the cold move.
    let offer = warm::offer_of(&ready);
    connection.set_read_timeout(Some(moves::STALL))?;

    // Held from here to the end, warm passes and the wait for idle included: nothing else of ic's recreates, updates or
    // sleeps the sandbox under the copy.
    let _held = lock::hold_for_person(slug)?;
    let was_running = docker::inspect(&container, "{{.State.Running}}").as_deref() == Some("true");
    update(&args.move_id, |attempt| {
        attempt.slug = slug.clone();
        attempt.role = "source".into();
        attempt.was_running = was_running;
    })?;
    let _beat = super::beat(&args.move_id);
    let mut stopped = false;
    let mut held_bytes = 0u64;
    let sent = (|| -> Result<Verdict> {
        if offer.warm {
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
                running: was_running,
            };
            let mut hands = DockerSource {
                slug: slug.clone(),
                container: container.clone(),
                on: here_target(),
                image: going.plan.image.clone(),
                log,
            };
            let went = warm::send(
                &mut session.send,
                &mut connection,
                going,
                &mut hands,
                &mut || {
                    stopped = true;
                    update(&args.move_id, |attempt| attempt.stopped = true)
                },
                idle::POLICY,
                &mut idle::RealClock::start(),
                log,
            )?;
            held_bytes = went.bytes;
        } else {
            if args.when_idle {
                crate::ui::note("the other computer's ic copies only with the sandbox stopped, so this move stops it now rather than when it is idle.");
            }
            if was_running {
                say(slug, "stopping", json!({}));
                power::run(Power::Stop, Some(slug.clone()))?;
                stopped = true;
                update(&args.move_id, |attempt| attempt.stopped = true)?;
            }
            let (plan, inspect) = build_plan(slug, false, log)?;
            held_bytes = send_all(
                &mut session,
                &mut connection,
                &args.move_id,
                &plan,
                inspect,
                asked,
                log,
            )?;
        }
        update(&args.move_id, |attempt| attempt.awaiting_verdict = true)?;
        say(slug, "verdict", json!({}));
        connection.set_read_timeout(Some(VERDICT_WAIT))?;
        match session.receive.next(&mut connection) {
            Ok((Kind::Verdict, payload)) => Ok(verdict_of(&payload)),
            Ok(_) => Err(Fail("the other computer answered out of turn.".into())),
            Err(Fail(reason)) => Err(Fail(format!("AMBIGUOUS:{reason}"))),
        }
    })();
    let outcome = match sent {
        Ok(Verdict::Up { host }) => {
            let _ = session.send.send(&mut connection, Kind::Ack, b"{}");
            let _ = session.send.end(&mut connection);
            park(slug, &host, &args.move_id, held_bytes)?;
            super::finish(&args.move_id);
            say(slug, "moved", json!({ "to": host }));
            crate::ui::done(&format!(
                "{slug} now runs on {host}. This computer keeps its stopped copy as {container}{MOVED_SUFFIX} for {} days.",
                moves::KEEP_DAYS
            ));
            return Ok(());
        }
        Ok(Verdict::Failed(reason)) => reason,
        Err(Fail(reason)) => {
            if let Some(reason) = reason.strip_prefix("AMBIGUOUS:") {
                super::finish(&args.move_id);
                say(
                    slug,
                    "failed",
                    json!({ "reason": reason, "ambiguous": true }),
                );
                bail!(
                    "everything was sent, and then the connection broke before the other computer said whether {slug} came up there ({reason}). \
                     {slug} stays stopped here so two copies never run: look on the other computer, and if it is not there, \
                     `ic sandbox start {slug}` brings it back here."
                );
            }
            if offer.warm {
                warm::abort(&mut session.send, &mut connection, &reason);
            }
            reason
        }
    };
    // Nothing reached the point of no return: the sandbox comes back here as it was.
    if stopped {
        if let Err(Fail(again)) = power::run(Power::Start, Some(slug.clone())) {
            crate::ui::warn(&format!("could not start {slug} again: {again}"));
        }
    }
    super::finish(&args.move_id);
    say(slug, "failed", json!({ "reason": outcome }));
    if stopped || !was_running {
        bail!("{slug} was not moved: {outcome} It is back as it was on this computer.");
    }
    bail!("{slug} was not moved: {outcome} It kept running here throughout.");
}

/// The source's warm move as it touches this computer: helpers on this machine's docker.
struct DockerSource<'a> {
    slug: String,
    container: String,
    on: Target,
    /// The image the sandbox runs, every helper's (GNU tar and find, as the cold move's).
    image: String,
    log: &'a Log,
}

impl SourceHands for DockerSource<'_> {
    fn look(&mut self, volume: &PlanVolume, out: &std::path::Path, strict: bool) -> Result<()> {
        let args = warm::look_args(&volume.name, volume.docker_data, &self.image);
        let refs: Vec<&str> = args.iter().map(String::as_str).collect();
        let (code, said) = stream::capture_to(
            moves::archive_command(&self.on, &refs),
            None,
            out,
            warm::LOOK_LIMIT,
        )?;
        warm::look_outcome(code, strict, &said, &volume.name)
    }

    fn reader(&mut self, volume: &PlanVolume, live: bool) -> std::process::Command {
        let name = moves::helper_name(&self.slug, "read");
        let _ = docker::capture_on(&self.on, &["rm", "-f", &name], docker::READ_LIMIT);
        let args = warm::look_tar_args(&name, &volume.name, volume.docker_data, &self.image, live);
        let refs: Vec<&str> = args.iter().map(String::as_str).collect();
        moves::archive_command(&self.on, &refs)
    }

    fn reader_gone(&mut self) {
        let _ = docker::capture_on(
            &self.on,
            &["rm", "-f", &moves::helper_name(&self.slug, "read")],
            docker::READ_LIMIT,
        );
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
        let record = std::fs::read_to_string(crate::record::record_path(&self.slug)).ok();
        Ok((plan, inspect, record))
    }

    fn keys(&mut self) -> Result<Vec<Vec<u8>>> {
        let mut keys = Vec::new();
        if let Some(key) = key_bytes(&self.container)? {
            keys.push([&[1u8][..], &key].concat());
        }
        if let Ok(key) = std::fs::read(crate::sandbox::backup::key_path(&self.slug)) {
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

/// Everything after the go-ahead on a cold move: the manifest, the keys, the image when asked, each volume, the end.
/// Answers the bytes the volumes hold.
fn send_all(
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
    let container = container_of(slug);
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
    if let Some(key) = key_bytes(&container)? {
        session
            .send
            .send(connection, Kind::Key, &[&[1u8][..], &key].concat())?;
    }
    if let Ok(key) = std::fs::read(crate::sandbox::backup::key_path(slug)) {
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
        let reading = moves::helper_name(slug, "read");
        let _ = docker::capture_on(&on, &["rm", "-f", &reading], docker::READ_LIMIT);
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
        let _ = docker::capture_on(&on, &["rm", "-f", &reading], docker::READ_LIMIT);
        let sent =
            sent.map_err(|Fail(reason)| Fail(format!("copying {}: {reason}", volume.name)))?;
        log.line(&format!("{}: {sent} bytes, {files} files", volume.name));
    }
    session.send.end(connection)?;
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
        args.push("--privileged".into());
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
/// move that left it (what a move back matches), the owner's name for it and what it holds (`ic sandbox moved`).
fn park(slug: &str, host: &str, move_id: &str, bytes: u64) -> Result<()> {
    // Read before the rename, off the live container's history volume.
    let name = crate::sandbox::loopback::display_names(&[slug.to_string()])
        .pop()
        .and_then(|(_, name)| name);
    let mut containers = Vec::new();
    for name in [container_of(slug), format!("{TUNNEL_PREFIX}{slug}")] {
        if !docker::container_exists(&name) {
            continue;
        }
        let moved = format!("{name}{MOVED_SUFFIX}");
        docker::quiet(&["stop", "-t", "30", &name]);
        docker::quiet(&["rm", "-f", &moved]);
        let ran = docker::capture_bounded(&["rename", &name, &moved], docker::READ_LIMIT)?;
        if ran.code != Some(0) {
            crate::ui::warn(&format!(
                "could not set {name} aside as {moved}: {}",
                ran.stderr.trim()
            ));
            continue;
        }
        containers.push(moved);
    }
    let inspect = docker::inspect(
        &format!("{}{MOVED_SUFFIX}", container_of(slug)),
        "{{json .Mounts}}",
    )
    .and_then(|mounts| serde_json::from_str::<Value>(&mounts).ok())
    .unwrap_or(Value::Null);
    let volumes: Vec<String> = moves::named_volumes(&json!({ "Mounts": inspect }))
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
    fn the_reading_helper_is_privileged_only_for_docker_data() {
        let plain = tar_out_args("h", "vol", false, "img");
        assert!(!plain.contains(&"--privileged".to_string()));
        assert!(plain.contains(&"vol:/from:ro".to_string()));
        assert!(tar_out_args("h", "vol", true, "img").contains(&"--privileged".to_string()));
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
