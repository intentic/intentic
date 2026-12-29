use std::io::Read;
use std::net::{TcpListener, TcpStream, UdpSocket};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::meet::{self, Welcome};
use super::out::Verdict;
use super::receive::{self, Carried, Hands, Mode};
use super::warm::{self, BaseOffer};
use super::wire::{self, Keys, Kind, Session};
use super::{
    arrival, free_helper, helper_gone, here_target, peer_path, peer_wake_path, quoted, say, update,
    Plan, VERSION,
};
use crate::docker::{self, Presence, Target};
use crate::engine::moves;
use crate::logfile::{intentic_home, Log};
use crate::sandbox::compose_out::{self, HostStamps};
use crate::sandbox::{at_rest, container_of, is_slug, labels, lock, parked_of, side, takeover};
use crate::util::{bail, Fail, Result};

/* THE TARGET'S HALF (`ic sandbox move-in`). Everything that can fail without the sandbox stopping fails here first, while
the source still runs: docker answers, no sandbox of that name is here, no different at-rest key for it is here, its
volumes are free, the disk has room, the base image is pulled by the digest the source runs and the overlay built from
the recipe the image's tag names. Only then does it listen, print its hkem/1 public key and wait for the source. Its
ready Ack offers the warm move, and the copy this computer still keeps of the sandbox from when it moved away, if any
(mod.rs "THE WARM MOVE"); that copy is left untouched until the source's first manifest says whether it is used. */

/// The most a plan may hold.
const MOST_PLAN: u64 = 16 * 1024 * 1024;
/// How long the container of a move that failed is tried to be removed, while an engine is busy or being started again.
const UNDO_WAIT: Duration = Duration::from_millis(if cfg!(test) { 300 } else { 10 * 60 * 1000 });
/// How long between two such tries.
const UNDO_PAUSE: Duration = Duration::from_millis(if cfg!(test) { 100 } else { 5000 });
/// How long the source is waited for to say that it knows what became of the sandbox, and a source that was told that
/// it failed to have read that.
const ANSWER_WAIT: Duration = Duration::from_secs(60);
const READING_WAIT: Duration = Duration::from_secs(10);
/// How long a started sandbox has to say its tunnel is up.
const TUNNEL_WAIT: Duration = Duration::from_secs(10 * 60);
/// How long the stream may say nothing: the source measures and lists each volume (`du`, the file manifest) before
/// its first byte, which takes minutes on a large one; its own reader is killed if it stalls (stream.rs).
const QUIET: Duration = Duration::from_secs(60 * 60);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Manager {
    Ic,
    Compose,
}

impl Manager {
    pub fn parse(word: &str) -> Option<Manager> {
        match word {
            "ic" => Some(Manager::Ic),
            "compose" => Some(Manager::Compose),
            _ => None,
        }
    }
}

pub struct InArgs {
    pub slug: String,
    pub move_id: String,
    /// The source's plan, as JSON, or `-` for stdin.
    pub plan: Option<String>,
    pub peer: Option<String>,
    pub manager: String,
}

pub fn run(args: InArgs) -> Result<()> {
    super::check_move_id(&args.move_id)?;
    if !is_slug(&args.slug) {
        bail!("'{}' is not a sandbox name.", args.slug);
    }
    if let Some(peer) = &args.peer {
        return super::hand_peer(&args.slug, &args.move_id, peer);
    }
    let Some(manager) = Manager::parse(&args.manager) else {
        bail!("--manager is `ic` or `compose`, not '{}'.", args.manager);
    };
    let plan = plan_of(&args)?;
    docker::require_daemon()?;
    super::recover();
    let log = Log::create_named("move", &format!("move-in-{}", args.slug))?;
    // To the end: nothing else of ic's makes a sandbox of this name meanwhile.
    let _held = lock::hold_for_person(&args.slug)?;
    take_in(&args.move_id, &plan, manager, &log)
}

/// The source's plan, as it was handed over.
fn plan_of(args: &InArgs) -> Result<Plan> {
    let text = match args.plan.as_deref() {
        Some("-") => {
            let mut text = String::new();
            std::io::stdin()
                .take(MOST_PLAN)
                .read_to_string(&mut text)
                .map_err(|err| Fail(format!("could not read stdin ({err})")))?;
            text
        }
        Some(text) => text.to_string(),
        None => bail!("hand the source's plan with --plan (JSON, or - for stdin)."),
    };
    let plan: Plan = serde_json::from_str(&text)
        .map_err(|err| Fail(format!("the plan is not readable: {err}")))?;
    if plan.v > VERSION {
        bail!("the other computer's ic is newer than this one: update ic here (it updates with this computer's agent), then move again.");
    }
    if plan.slug != args.slug {
        bail!(
            "the plan is for {}, not {}.",
            quoted(&plan.slug, 80),
            args.slug
        );
    }
    if let Some(why) = super::unusable(&plan) {
        bail!("{why}");
    }
    Ok(plan)
}

/// How the move ended on this computer.
#[derive(Debug, PartialEq)]
struct Settled {
    verdict: Verdict,
    /// What of a failed move could not be taken away again.
    left: Option<String>,
    /// The sandbox's container is among that, so whether it runs here is not known.
    in_doubt: bool,
}

/// The whole of it, under the move's entry.
fn take_in(move_id: &str, plan: &Plan, manager: Manager, log: &Log) -> Result<()> {
    let slug = &plan.slug;
    super::begin(move_id, slug, "target")?;
    let beating = super::beat(move_id);
    // For what fails before the source is let in there is nobody to tell.
    let settled =
        receive(move_id, plan, manager, log).unwrap_or_else(|Fail(why)| undone(move_id, slug, why));
    drop(beating);
    for file in [peer_path(move_id), peer_wake_path(move_id)] {
        let _ = std::fs::remove_file(file);
    }
    if let Verdict::Failed(why) = settled.verdict {
        say(slug, "failed", json!({ "reason": why }));
        let left = settled
            .left
            .as_deref()
            .unwrap_or("What this computer made for it is removed.");
        bail!("{slug} was not moved here: {why} {left}");
    }
    Ok(())
}

/// Takes away again what this move made here.
fn undone(move_id: &str, slug: &str, why: String) -> Settled {
    let verdict = Verdict::Failed(why);
    let began = Instant::now();
    // allow(product-polling): docker still removing what this made says nothing when it is done; a bounded number of tries.
    while let Some(left) = super::taken_away(move_id) {
        let container = container_of(slug);
        let stays =
            super::attempt_of(move_id).is_some_and(|kept| kept.containers.contains(&container));
        if !stays {
            return Settled {
                verdict,
                left: Some(left),
                in_doubt: false,
            };
        }
        if began.elapsed() > UNDO_WAIT {
            return Settled {
                verdict,
                left: Some(format!(
                    "{left} The other computer was not told that it failed, since its copy would then start while this one may run."
                )),
                in_doubt: true,
            };
        }
        std::thread::sleep(UNDO_PAUSE);
    }
    Settled {
        verdict,
        left: None,
        in_doubt: false,
    }
}

/// Gets ready, lets the source in, takes the sandbox from it and tells it what became of that. Fails for what happens
/// before the source is there.
fn receive(move_id: &str, plan: &Plan, manager: Manager, log: &Log) -> Result<Settled> {
    let slug = &plan.slug;
    say(slug, "checking", json!({}));
    let fresh_nix = super::leaves_nix_behind(plan, super::engine_arch(&here_target()).as_deref());
    if fresh_nix {
        log.line(&format!(
            "the source runs {}, this computer another processor: its Nix store stays there and is rebuilt here",
            plan.arch.as_deref().unwrap_or("?")
        ));
    }
    let (need_image, kept) = prepare(plan, fresh_nix, log)?;
    let offer = kept.as_ref().map(|(_, offer)| offer.clone());
    let keys = Keys::generate()?;
    let listener = TcpListener::bind(("0.0.0.0", 0))?;
    let port = listener.local_addr()?.port();
    // `warm` and `base` for the daemon: this side copies warm when the source does, and keeps a copy to send onto.
    say(
        slug,
        "ready",
        json!({ "publicKey": wire::encode_key(&keys.public), "listen": lan_addresses(port), "port": port, "warm": true, "base": offer.is_some() }),
    );
    let word = warm::ack(need_image, fresh_nix, offer.as_ref());
    let (mut connection, mut session) =
        meet::admit(&listener, &keys, move_id, &word, Welcome::default())?;
    let mut hands = DockerHands {
        move_id: move_id.to_string(),
        plan,
        on: here_target(),
        kept,
        fresh_nix,
        staging: arrival::staging(move_id),
    };
    Ok(settle(
        &mut connection,
        &mut session,
        &mut hands,
        manager,
        log,
    ))
}

/// The sandbox taken from its source, which is there, and made here or taken away again. The source is told which, once
/// it is so.
fn settle(
    connection: &mut TcpStream,
    session: &mut Session,
    hands: &mut DockerHands,
    manager: Manager,
    log: &Log,
) -> Settled {
    let plan = hands.plan;
    let slug = &plan.slug;
    let settled = match take_and_make(connection, session, hands, manager, log) {
        Ok(host) => Settled {
            verdict: Verdict::Up { host },
            left: None,
            in_doubt: false,
        },
        Err(Fail(why)) => undone(&hands.move_id, slug, why),
    };
    if let Verdict::Up { host } = &settled.verdict {
        say(slug, "moved", json!({ "host": host }));
        crate::ui::done(&format!("{slug} moved here from {} and is up.", plan.from));
    }
    // In doubt, the source hears nothing: it starts its copy again when it hears that this move failed, and there would
    // be two.
    if !settled.in_doubt
        && !tell(connection, session, &settled.verdict)
        && matches!(settled.verdict, Verdict::Up { .. })
    {
        crate::ui::warn(&format!(
            "{slug} is up here, but the other computer could not be told: it keeps its copy stopped until somebody looks."
        ));
    }
    settled
}

/// Answers this computer's label. The move's entry is closed then: the sandbox is this computer's.
fn take_and_make(
    connection: &mut TcpStream,
    session: &mut Session,
    hands: &mut DockerHands,
    manager: Manager,
    log: &Log,
) -> Result<String> {
    let (move_id, plan) = (hands.move_id.clone(), hands.plan);
    connection.set_read_timeout(Some(QUIET))?;
    connection.set_write_timeout(Some(moves::STALL))?;
    let fresh_nix = hands.fresh_nix;
    let carried = receive::take(session, connection, &move_id, plan, fresh_nix, hands)?;
    if plan.key_id.is_some() && carried.at_rest_key.is_none() {
        // Made without it, the sandbox could not open what it stored encrypted.
        bail!("the at-rest key that the plan named did not arrive.");
    }
    update(&move_id, |attempt| attempt.arrived = true)?;
    let host = make(&move_id, plan, &carried, manager, log)?;
    if carried.mode == Mode::Warm && !carried.looked.is_empty() {
        let kept = arrival::Arrival {
            move_id: move_id.clone(),
            from: plan.from.clone(),
            at: crate::sandbox::now_ms(),
            volumes: carried.looked.clone(),
        };
        if let Err(Fail(reason)) = arrival::commit(&plan.slug, &kept) {
            log.line(&format!(
                "could not keep what arrived for a move back: {reason}"
            ));
        }
    }
    super::finish(&move_id)?;
    Ok(host)
}

/// Tells the source what became of the sandbox. False when it may not know.
fn tell(connection: &mut TcpStream, session: &mut Session, verdict: &Verdict) -> bool {
    let word = match verdict {
        Verdict::Up { host } => json!({ "ok": true, "host": host }),
        Verdict::Failed(why) => json!({ "ok": false, "reason": why }),
    };
    let told = session
        .send
        .send(connection, Kind::Verdict, word.to_string().as_bytes())
        .and_then(|()| session.send.end(connection));
    if told.is_err() {
        return false;
    }
    if matches!(verdict, Verdict::Up { .. }) {
        let _ = connection.set_read_timeout(Some(ANSWER_WAIT));
        let _ = session.receive.next(connection);
    } else {
        // What the source still had on its way.
        meet::drain(connection, READING_WAIT);
    }
    true
}

/* ——— Before anything stops on the source. ——— */

/// The copy this computer keeps of the sandbox from when it moved away, and how it is offered.
type Kept = Option<(moves::Moved, BaseOffer)>;

/// Every check and download that can happen while the source still runs. Answers whether the image must ride the
/// stream after all, and the kept copy offered as the base. `fresh_nix`: the Nix store will not arrive, so its bytes need
/// no room here.
pub(super) fn prepare(plan: &Plan, fresh_nix: bool, log: &Log) -> Result<(bool, Kept)> {
    let slug = &plan.slug;
    let on = here_target();
    for name in [container_of(slug), parked_of(slug)] {
        match docker::container_presence(&name) {
            Presence::Absent => {}
            Presence::Exists => bail!("a sandbox {slug} is already on this computer ({name}). Remove it here first if this move is to replace it."),
            Presence::Unknown(why) => bail!("could not look for {name}: {why}"),
        }
    }
    let key_path = at_rest::sandbox_key(slug);
    if key_path.exists() {
        let existing = std::fs::read(&key_path)
            .map_err(|err| Fail(format!("could not read {}: {err}", key_path.display())))?;
        if at_rest::key_id_of(&existing) != plan.key_id {
            bail!(
                "this computer already holds a different at-rest key for {slug} ({}), and a key is never overwritten: it may be the only one that opens something. Move it aside if it is no longer needed, then move again.",
                key_path.display()
            );
        }
    }
    let base_here =
        |digest: &str| moves::repo_digest(&on, &plan.base_image).as_deref() == Some(digest);
    say(slug, "pulling", json!({ "image": plan.base_image }));
    let base_ok = match &plan.base_digest {
        Some(digest) => {
            base_here(digest) || moves::pull_as(&on, digest, &plan.base_image, slug, log)
        }
        None => docker::image_exists(&plan.base_image),
    };
    let mut need_image = false;
    if plan.image == plan.base_image {
        need_image = !base_ok;
    } else if docker::image_exists(&plan.image) && !plan.carry_image {
        // Already here: the same tag names the same recipe on the same base.
    } else if let Some(digest) = &plan.image_digest {
        if !moves::pull_as(&on, digest, &plan.image, slug, log) {
            need_image = true;
        }
    } else if let (Some(recipe), true) = (
        // The plan came through the sandbox that asked for the move: a recipe counts only when it is the one the
        // image's tag names.
        plan.recipe.as_ref().filter(|recipe| {
            super::out::recipe_for(&plan.image, std::slice::from_ref(recipe)).is_some()
        }),
        base_ok,
    ) {
        say(slug, "building", json!({ "image": plan.image }));
        build(slug, &plan.image, &plan.base_image, recipe, log)?;
    } else {
        need_image = true;
    }
    if need_image {
        say(
            slug,
            "image",
            json!({ "image": plan.image, "carried": true }),
        );
    }
    let helper = [&plan.image, &plan.base_image]
        .into_iter()
        .find(|image| docker::image_exists(image))
        .cloned();
    let planned: Vec<String> = plan.volumes.iter().map(|v| v.name.clone()).collect();
    let mut here: Vec<&String> = Vec::new();
    for volume in &planned {
        if volume_exists(&on, volume)? {
            here.push(volume);
        }
    }
    let kept = warm::base_offer(
        &moves::load_journal(),
        slug,
        crate::sandbox::now_ms(),
        &planned,
        |volume| here.iter().any(|one| *one == volume),
    );
    if let Some((moved, offer)) = &kept {
        log.line(&format!(
            "keeps {}'s copy from move {} ({} of its volumes): offered as the base",
            slug,
            offer.move_id,
            offer.volumes.len()
        ));
        say(
            slug,
            "base",
            json!({ "volumes": offer.volumes.len(), "movedAt": moved.at }),
        );
    }
    for volume in here {
        // The kept copy's volumes wait for the source's first manifest: used as the base, or freed then.
        if kept
            .as_ref()
            .is_some_and(|(_, offer)| offer.volumes.contains(volume))
        {
            continue;
        }
        free_volume(&on, slug, volume, helper.as_deref())?;
    }
    if let Some(helper) = &helper {
        if let Some(free) = free_bytes(&on, slug, helper) {
            // The kept copy's room is this move's either way: written onto, or freed before anything is copied.
            let kept_bytes: u64 = match &kept {
                Some((moved, offer)) => moved.bytes.unwrap_or_else(|| {
                    offer
                        .volumes
                        .iter()
                        .map(|volume| moves::volume_bytes(&on, volume, helper).unwrap_or(0))
                        .sum()
                }),
                None => 0,
            };
            let free = free.saturating_add(kept_bytes);
            let left_behind: u64 = plan
                .volumes
                .iter()
                .filter(|volume| fresh_nix && super::is_nix_store(slug, &volume.name))
                .map(|volume| volume.bytes)
                .sum();
            let needed = plan
                .bytes
                .saturating_sub(left_behind)
                .saturating_add(moves::SPARE_BYTES);
            if free < needed {
                bail!(
                    "this computer has {:.1} GB free where docker keeps volumes, and {slug} needs about {:.1} GB. Free some space, then move again.",
                    free as f64 / 1e9,
                    needed as f64 / 1e9
                );
            }
        }
    }
    Ok((need_image, kept))
}

/// Whether this computer has a volume of that name.
fn volume_exists(on: &Target, volume: &str) -> Result<bool> {
    match moves::presence_on(on, &["volume", "inspect", volume]) {
        Presence::Exists => Ok(true),
        Presence::Absent => Ok(false),
        Presence::Unknown(why) => {
            bail!("docker does not say whether it has a volume named {volume}: {why}")
        }
    }
}

/// The overlay built here from the recipe the source's image was built from, under the very tag it runs.
fn build(slug: &str, image: &str, base: &str, recipe: &str, log: &Log) -> Result<()> {
    let from = crate::sandbox::recreate::overlay_base(recipe).unwrap_or_else(|| base.to_string());
    if from != base && !docker::image_exists(&from) {
        docker::quiet(&["tag", base, &from]);
    }
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("overlay.Dockerfile");
    std::fs::write(&path, recipe)?;
    crate::sandbox::recreate::build_overlay(image, slug, &path, false, &from, log)
}

/// Frees the name of a volume that is here: one this computer kept when the sandbox moved away from it, which goes with
/// the copy it belonged to, or an empty one. Anything else is somebody's data.
fn free_volume(on: &Target, slug: &str, volume: &str, helper: Option<&str>) -> Result<()> {
    let mut left_here = false;
    for moved in moves::load_journal().moved {
        if moved.removed
            || moved.slug != slug
            || moved.from != moves::DEVICE_FROM
            || !moved.volumes.iter().any(|v| v == volume)
        {
            continue;
        }
        left_here = true;
        for container in &moved.containers {
            let _ = moves::removed_on(on, &["rm", "-f", container]);
        }
    }
    if !left_here && !helper.is_some_and(|helper| volume_empty(on, volume, helper)) {
        bail!("a volume named {volume} already holds data on this computer, and no earlier move left it here. Remove or rename it, then move again.");
    }
    moves::run_on(on, &["volume", "rm", volume], docker::READ_LIMIT)
}

fn volume_empty(on: &Target, volume: &str, helper: &str) -> bool {
    let mount = format!("{volume}:/v:ro");
    docker::capture_on(
        on,
        &[
            "run",
            "--rm",
            "--network",
            "none",
            "--log-driver",
            "none",
            "-v",
            &mount,
            "--entrypoint",
            "sh",
            helper,
            "-c",
            "ls -A /v | head -c 1",
        ],
        Duration::from_secs(120),
    )
    .is_ok_and(|ran| ran.code == Some(0) && ran.stdout.trim().is_empty())
}

/// Free bytes where docker keeps its volumes, measured from inside a fresh one.
fn free_bytes(on: &Target, slug: &str, helper: &str) -> Option<u64> {
    let probe = free_helper(on, slug, "space");
    let mount = format!("{probe}:/probe");
    let ran = docker::capture_on(
        on,
        &[
            "run",
            "--rm",
            "--name",
            &probe,
            "--network",
            "none",
            "--log-driver",
            "none",
            "-v",
            &mount,
            "--entrypoint",
            "df",
            helper,
            "-B1",
            "--output=avail",
            "/probe",
        ],
        Duration::from_secs(120),
    );
    helper_gone(on, &probe);
    let _ = moves::removed_on(on, &["volume", "rm", "-f", &probe]);
    ran.ok()
        .filter(|ran| ran.code == Some(0))
        .and_then(|ran| ran.stdout.lines().last()?.trim().parse().ok())
}

/// Where this computer is reached on its network, for the source's direct dial: the address its default route leaves from
/// (asked of the operating system with a UDP socket that sends nothing). Never loopback, which on the source would be the
/// source itself, and never an IPv6 one, which this side does not listen on.
fn lan_addresses(port: u16) -> Vec<String> {
    let route = || -> Option<std::net::IpAddr> {
        let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
        socket.connect("192.0.2.1:9").ok()?;
        Some(socket.local_addr().ok()?.ip())
    };
    route()
        .filter(|ip| !ip.is_loopback() && !ip.is_unspecified())
        .map(|ip| std::net::SocketAddr::new(ip, port).to_string())
        .into_iter()
        .collect()
}

/* ——— The stream (receive.rs reads it; this is what it does to this computer). ——— */

struct DockerHands<'a> {
    move_id: String,
    plan: &'a Plan,
    on: Target,
    kept: Kept,
    fresh_nix: bool,
    /// Where the looks a warm move checks its volumes by wait, to become the arrival once the sandbox is up.
    staging: PathBuf,
}

impl DockerHands<'_> {
    /// The kept copy is this move's from here on: its containers go, and so do its volumes that are not `wanted`. Answers
    /// the others. This move answers for all of it before the journal of the kept copies forgets it, so none is ever
    /// nobody's.
    fn take_kept(&mut self, wanted: &[String]) -> Result<Vec<String>> {
        let Some((moved, offer)) = self.kept.take() else {
            return Ok(Vec::new());
        };
        let taken: Vec<String> = offer
            .volumes
            .iter()
            .filter(|volume| wanted.contains(volume))
            .cloned()
            .collect();
        update(&self.move_id, |attempt| {
            attempt.containers.extend(moved.containers.iter().cloned());
            attempt.volumes.extend(taken.iter().cloned());
        })?;
        for container in &moved.containers {
            if let Some(why) = moves::removed_on(&self.on, &["rm", "-f", container]) {
                bail!("could not remove {container}, the copy kept here: {why}");
            }
        }
        for volume in offer.volumes.iter().filter(|one| !taken.contains(one)) {
            moves::run_on(&self.on, &["volume", "rm", volume], docker::READ_LIMIT)?;
        }
        moves::update_journal(|journal| {
            for entry in journal.moved.iter_mut() {
                if entry.slug == moved.slug && entry.at == moved.at && entry.from == moved.from {
                    entry.removed = true;
                }
            }
        })?;
        // A cleanup may have been at it since it was offered.
        let mut here = Vec::new();
        for volume in taken {
            if volume_exists(&self.on, &volume)? {
                here.push(volume);
            }
        }
        Ok(here)
    }
}

impl Hands for DockerHands<'_> {
    fn begin(&mut self, mode: Mode, base: &[String]) -> Result<Vec<String>> {
        if mode == Mode::Cold {
            // A source from before the warm move copies every volume whole: the kept copy goes first, as it always did.
            let kept = self.take_kept(&[])?;
            debug_assert!(kept.is_empty());
            return Ok(Vec::new());
        }
        let slug = &self.plan.slug;
        let staging = self.staging.to_string_lossy().to_string();
        update(&self.move_id, |attempt| attempt.files.push(staging.clone()))?;
        std::fs::create_dir_all(&self.staging)
            .map_err(|err| Fail(format!("could not make {staging}: {err}")))?;
        // What the source sends changes onto, and the Nix store it leaves behind when the copy here holds this
        // computer's own: kept as it is, for the first boot to rebuild the profile from.
        let mut wanted: Vec<String> = base.to_vec();
        wanted.extend(
            self.plan
                .volumes
                .iter()
                .filter(|v| self.fresh_nix && super::is_nix_store(slug, &v.name))
                .map(|v| v.name.clone()),
        );
        let taken = self.take_kept(&wanted)?;
        if let Some(missing) = base.iter().find(|volume| !taken.contains(volume)) {
            bail!("the other computer sends changes onto {missing}, which this computer does not keep.");
        }
        if !taken.is_empty() {
            say(slug, "base", json!({ "taken": taken.len() }));
        }
        Ok(taken)
    }

    fn create_volume(
        &mut self,
        name: &str,
        labels: &std::collections::BTreeMap<String, String>,
    ) -> Result<()> {
        create_volume(&self.on, &self.move_id, name, labels)
    }

    fn writer(&mut self, name: &str, docker_data: bool) -> Result<std::process::Command> {
        let helper = helper_image(self.plan)?;
        let writing = free_helper(&self.on, &self.plan.slug, "write");
        let args = tar_in_args(&writing, name, docker_data, &helper);
        let refs: Vec<&str> = args.iter().map(String::as_str).collect();
        Ok(moves::archive_command(&self.on, &refs))
    }

    fn image_loader(&mut self) -> std::process::Command {
        moves::archive_command(&self.on, &["load", "-q"])
    }

    fn image_here(&mut self, image: &str) -> bool {
        docker::image_exists(image)
    }

    fn remove(&mut self, name: &str, docker_data: bool, paths: &[&[u8]]) -> Result<()> {
        let list = tempfile::NamedTempFile::new()?;
        {
            let mut file = std::io::BufWriter::new(list.as_file());
            for path in paths {
                std::io::Write::write_all(&mut file, path)?;
                std::io::Write::write_all(&mut file, &[0])?;
            }
            std::io::Write::flush(&mut file)?;
        }
        let remover = free_helper(&self.on, &self.plan.slug, "remove");
        let args = warm::remove_args(&remover, name, docker_data, &helper_image(self.plan)?);
        let refs: Vec<&str> = args.iter().map(String::as_str).collect();
        let sink = tempfile::NamedTempFile::new()?;
        let removed = super::stream::capture_to(
            moves::archive_command(&self.on, &refs),
            Some(std::fs::File::open(list.path())?),
            sink.path(),
            Duration::from_secs(30 * 60),
        );
        helper_gone(&self.on, &remover);
        let (code, said) = removed?;
        if code != Some(0) {
            bail!(
                "could not remove what {name} no longer holds: {}",
                moves::last_words(&said)
            );
        }
        Ok(())
    }

    fn cold_manifest(&mut self, name: &str, docker_data: bool) -> Result<(u64, String)> {
        moves::manifest(&self.on, name, &helper_image(self.plan)?, docker_data)
    }

    fn look(&mut self, name: &str, docker_data: bool) -> Result<PathBuf> {
        let out = arrival::index(&self.staging, name);
        let looker = free_helper(&self.on, &self.plan.slug, "look");
        let args = warm::look_args(&looker, name, docker_data, &helper_image(self.plan)?);
        let refs: Vec<&str> = args.iter().map(String::as_str).collect();
        let looked = super::stream::capture_to(
            moves::archive_command(&self.on, &refs),
            None,
            &out,
            warm::LOOK_LIMIT,
        );
        helper_gone(&self.on, &looker);
        let (code, said) = looked?;
        warm::look_outcome(code, true, &said, name)?;
        Ok(out)
    }

    fn writer_gone(&mut self) {
        helper_gone(&self.on, &moves::helper_name(&self.plan.slug, "write"));
    }
}

pub(super) fn helper_image(plan: &Plan) -> Result<String> {
    [&plan.image, &plan.base_image]
        .into_iter()
        .find(|image| docker::image_exists(image))
        .cloned()
        .ok_or_else(|| {
            Fail(format!(
                "neither {} nor {} is on this computer to copy with.",
                plan.image, plan.base_image
            ))
        })
}

/// The helper that writes a tar from its stdin into a volume (engine/moves.rs's `copy_volume`, writing end). Pure.
pub fn tar_in_args(name: &str, volume: &str, docker_data: bool, helper: &str) -> Vec<String> {
    let mut args: Vec<String> = [
        "run",
        "--rm",
        "-i",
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
        format!("{volume}:/to"),
        "--entrypoint".into(),
        "tar".into(),
        helper.into(),
    ]);
    args.extend(moves::TAR_IN.iter().map(|s| s.to_string()));
    args
}

/// The volume, with the labels it had there and this side named where the source's was. It is this move's to remove from
/// before it is there, so nobody else's may have the name.
pub(super) fn create_volume(
    on: &Target,
    move_id: &str,
    volume: &str,
    given: &std::collections::BTreeMap<String, String>,
) -> Result<()> {
    if volume_exists(on, volume)? {
        bail!(
            "a volume named {volume} was made on this computer while the sandbox was on its way."
        );
    }
    let here = side::here().wire();
    let mut args: Vec<String> = vec!["volume".into(), "create".into()];
    for (key, value) in given {
        let value = if key == labels::SIDE {
            here.as_str()
        } else {
            value.as_str()
        };
        args.extend(["--label".into(), format!("{key}={value}")]);
    }
    args.push(volume.to_string());
    update(move_id, |attempt| attempt.volumes.push(volume.to_string()))?;
    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    moves::run_on(on, &refs, docker::READ_LIMIT)
}

/* ——— Making it, as this computer's own. ——— */

/// The source's inspect as this machine's: its side stamps (HOST_PLATFORM, HOST_ENV, HOST_ENGINE, HOST_SANDBOX_SLUG) and
/// ic's side label dropped, so the recreate stamps this side as it does for a container that names none (stamp_args:
/// the engine and slug of this computer's run), and its HOST_LABEL this machine's. Pure.
pub fn restamped(inspect: &Value, label: &str) -> Value {
    let mut inspect = inspect.clone();
    let dropped = [
        "HOST_PLATFORM=",
        "HOST_ENV=",
        "HOST_ENGINE=",
        "HOST_SANDBOX_SLUG=",
        "HOST_LABEL=",
    ];
    if let Some(env) = inspect["Config"]["Env"].as_array_mut() {
        env.retain(|pair| {
            !pair
                .as_str()
                .is_some_and(|pair| dropped.iter().any(|name| pair.starts_with(name)))
        });
        if !label.is_empty() {
            env.push(Value::String(format!("HOST_LABEL={label}")));
        }
    }
    if let Some(labels) = inspect["Config"]["Labels"].as_object_mut() {
        labels.remove(labels::SIDE);
    }
    inspect
}

/// The record a moved sandbox starts with: what it is and what it was asked to be, nothing about the swaps and
/// versions kept on the computer it left. Pure.
pub fn carried_record(text: &str) -> crate::record::ChannelRecord {
    let was = crate::record::parse(text);
    crate::record::ChannelRecord {
        channel: was.channel,
        current: was.current,
        current_version: was.current_version,
        desired: was.desired,
        egress: was.egress,
        report_key: was.report_key,
        report_platform: was.report_platform,
        ..crate::record::ChannelRecord::default()
    }
}

/// Write a carried key unless this computer already holds the same one; a different one is never overwritten.
fn place_key(move_id: &str, path: &Path, bytes: &[u8], what: &str) -> Result<bool> {
    if at_rest::place(path, bytes)? {
        let file = path.to_string_lossy().to_string();
        update(move_id, |attempt| attempt.files.push(file))?;
        return Ok(true);
    }
    let here = std::fs::read(path).unwrap_or_default();
    if here != bytes
        && at_rest::key_id_of(&here).is_none_or(|id| Some(id) != at_rest::key_id_of(bytes))
    {
        bail!("this computer already holds a different {what} for this sandbox ({}); it is never overwritten.", path.display());
    }
    Ok(false)
}

pub(super) fn make(
    move_id: &str,
    plan: &Plan,
    carried: &Carried,
    manager: Manager,
    log: &Log,
) -> Result<String> {
    let slug = &plan.slug;
    let on = here_target();
    let container = container_of(slug);
    let label = crate::sandbox::connect::machine_label();
    say(
        slug,
        "creating",
        json!({ "manager": if manager == Manager::Ic { "ic" } else { "compose" } }),
    );

    let key_path = match &carried.at_rest_key {
        Some(key) => {
            if at_rest::key_id_of(key) != plan.key_id {
                bail!("the at-rest key that arrived is not the one the plan named.");
            }
            let path = at_rest::sandbox_key(slug);
            place_key(move_id, &path, key, "at-rest key")?;
            Some(path)
        }
        None => None,
    };
    if let Some(key) = &carried.backup_key {
        let path = crate::sandbox::backup::key_path(slug);
        if let Err(Fail(reason)) = place_key(move_id, &path, key, "backup key") {
            crate::ui::warn(&format!(
                "{reason} Backups made on {} stay readable with its key there.",
                plan.from
            ));
        }
    }
    if let Some(text) = &carried.manifest.record {
        let path = crate::record::record_path(slug);
        if !path.exists() {
            let file = path.to_string_lossy().to_string();
            update(move_id, |attempt| attempt.files.push(file))?;
            crate::record::write(slug, &carried_record(text))?;
        }
    }

    moves::ensure_network_on(&on, slug)?;
    let mut inspect = restamped(&carried.manifest.inspect, &label);
    // A source that sent what its container was given and what its image says together: the image is the sandbox's word.
    let given = moves::given_beside(&on, &inspect, &plan.image)?;
    inspect["Config"]["Env"] = json!(given);
    let mut create = moves::placeholder_args(&inspect, &container, &plan.image);
    if let (Manager::Compose, Some(key)) = (manager, &key_path) {
        // The Compose folder copies the key the container mounts: the placeholder mounts it for that read alone.
        let image = create.pop().expect("the image ends the line");
        create.extend([
            "-v".into(),
            docker::bind_spec(key, &format!("{}:ro", at_rest::KEY_MOUNT))?,
            image,
        ]);
    }
    match docker::container_presence(&container) {
        Presence::Absent => {}
        Presence::Exists => {
            bail!("{container} was made on this computer while the sandbox was on its way.")
        }
        Presence::Unknown(why) => bail!("could not look for {container}: {why}"),
    }
    // The Nix store's volume, when the recreate will be what makes it here: a sandbox from before each had one brings
    // none along.
    let store = Some(crate::sandbox::nix_store::volume(slug))
        .filter(|name| moves::presence_on(&on, &["volume", "inspect", name]).absent());
    update(move_id, |attempt| {
        attempt.containers.push(container.clone());
        attempt.containers.push(parked_of(slug));
        attempt.volumes.extend(store);
    })?;
    let refs: Vec<&str> = create.iter().map(String::as_str).collect();
    moves::run_on(&on, &refs, Duration::from_secs(120))?;
    takeover::mark(&container, Some(&inspect), takeover::By::Move)?;

    match manager {
        Manager::Ic => {
            say(slug, "starting", json!({}));
            let probation = std::env::var("IC_PROBATION_SECONDS").ok();
            std::env::set_var("IC_PROBATION_SECONDS", "0");
            let made = moves::with_key_file(key_path.as_deref(), || {
                crate::sandbox::recreate::run(
                    crate::sandbox::recreate::Mode::Reshape(crate::shape::Ask::default()),
                    Some(slug.clone()),
                    crate::sandbox::recreate::Preflight::Skip,
                )
            });
            match probation {
                Some(value) => std::env::set_var("IC_PROBATION_SECONDS", value),
                None => std::env::remove_var("IC_PROBATION_SECONDS"),
            }
            made.map_err(|Fail(reason)| {
                Fail(format!("the sandbox did not come up here: {reason}"))
            })?;
            if !plan.running {
                crate::sandbox::power::run(crate::sandbox::power::Power::Stop, Some(slug.clone()))?;
            }
        }
        Manager::Compose => {
            let dir = compose_out::default_dir(&intentic_home(), slug);
            if !dir.exists() {
                let folder = dir.to_string_lossy().to_string();
                update(move_id, |attempt| attempt.files.push(folder))?;
            }
            let here = side::here();
            let stamps = HostStamps {
                platform: Some(here.platform.clone()),
                label: Some(label.clone()).filter(|label| !label.is_empty()),
                env: here.env.clone(),
            };
            compose_out::write_folder_as(slug, &dir, Some(stamps))?;
            moves::run_on(&on, &["rm", "-f", &container], docker::READ_LIMIT)?;
            if plan.running {
                say(
                    slug,
                    "starting",
                    json!({ "compose": dir.to_string_lossy() }),
                );
                compose_up(&dir, log)?;
            }
        }
    }
    if plan.running && plan.reachable {
        wait_tunnel(slug, &container)?;
    }
    Ok(label)
}

fn compose_up(dir: &PathBuf, log: &Log) -> Result<()> {
    let mut command = docker::command(&["compose", "up", "-d"]);
    command.current_dir(dir);
    let ran = docker::bounded(command, Duration::from_secs(60 * 60))?;
    log.line(&format!("compose up: {} {}", ran.stdout, ran.stderr));
    if ran.code != Some(0) {
        bail!(
            "docker compose up failed in {}: {}",
            dir.display(),
            moves::last_words(&ran.stderr)
        );
    }
    Ok(())
}

/// Wait for the started sandbox's own reach probe to say its tunnel is up, as it said on the source.
pub(super) fn wait_tunnel(slug: &str, container: &str) -> Result<()> {
    say(slug, "waiting-tunnel", json!({}));
    let started = Instant::now();
    // allow(product-polling): the sandbox's reach probe writes its state inside the container and tells nobody; read every few seconds until it says reachable, bounded by TUNNEL_WAIT.
    loop {
        if crate::health::reach_state(container).as_deref() == Some("reachable") {
            return Ok(());
        }
        if started.elapsed() > TUNNEL_WAIT {
            bail!(
                "it started here, but its tunnel did not come up within {} minutes.",
                TUNNEL_WAIT.as_secs() / 60
            );
        }
        std::thread::sleep(Duration::from_secs(5));
    }
}

#[cfg(all(test, unix))]
mod end_tests;
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_moved_container_is_stamped_as_this_machines() {
        let inspect = json!({
            "Config": {
                "Env": ["CONNECT_TOKEN=t", "HOST_PLATFORM=windows", "HOST_ENV=x", "HOST_ENGINE=docker-desktop", "HOST_SANDBOX_SLUG=s", "HOST_LABEL=rog"],
                "Labels": { "dev.intentic.side": "windows", "dev.intentic.sandbox": "s" }
            }
        });
        let ours = restamped(&inspect, "z440");
        assert_eq!(
            ours["Config"]["Env"],
            json!(["CONNECT_TOKEN=t", "HOST_LABEL=z440"])
        );
        assert_eq!(
            ours["Config"]["Labels"],
            json!({ "dev.intentic.sandbox": "s" })
        );
        assert_eq!(side::created_on_inspected(&ours), None);
    }

    #[test]
    fn a_carried_record_keeps_what_the_sandbox_is_not_where_it_was() {
        let text = "channel=beta\ncurrent=ghcr.io/intentic/sandbox:beta\ncurrent_version=1.2.3\nprevious=old\nheld=true\nstaged=x\n";
        let record = carried_record(text);
        assert_eq!(record.channel.as_deref(), Some("beta"));
        assert_eq!(record.current_version.as_deref(), Some("1.2.3"));
        assert_eq!(record.previous, None);
        assert_eq!(record.staged, None);
        assert!(!record.held);
    }

    #[test]
    fn the_writing_helper_reads_dockers_marks_only_in_docker_data() {
        let plain = tar_in_args("h", "vol", false, "img");
        assert!(plain.contains(&"vol:/to".to_string()) && plain.contains(&"-i".to_string()));
        assert!(!plain.contains(&"--cap-add=SYS_ADMIN".to_string()));
        assert!(tar_in_args("h", "vol", true, "img").contains(&"--cap-add=SYS_ADMIN".to_string()));
        assert_eq!(Manager::parse("compose"), Some(Manager::Compose));
        assert_eq!(Manager::parse("swarm"), None);
    }

    #[test]
    fn listen_addresses_are_never_loopback() {
        for address in lan_addresses(4242) {
            assert!(address.ends_with(":4242"));
            assert!(!address.starts_with("127.") && !address.starts_with("[::1]"));
        }
    }
}
