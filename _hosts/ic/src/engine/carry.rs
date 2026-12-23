//! Carrying this PC's sandboxes from one of the engine's daemons to the other: `ic engine daemon <next>`.
//!
//! The daemon the engine does not run is started beside the one it does (engine/rootfs/side), and what the sandboxes
//! need goes across inside the engine: their images, unpacked, while they still run, then, with them stopped, their
//! volumes, cloned where the disk can share blocks (XFS, the keeper's data disk). Then the engine changes daemons and
//! each sandbox is made again from its own record, as after a move between engines, whose steps and journal these are
//! (moves.rs). A switch that does not work out is taken back whole, and so is one whose ic was killed ([`recover`]). The
//! daemon that was left keeps its copies, stopped, for [`KEEP_DAYS`], then [`clean_up`] opens it once more to clear
//! them away.
#![cfg_attr(not(windows), allow(dead_code))]

use std::path::Path;
use std::time::{Duration, Instant};

use serde_json::json;

use super::daemon::Daemon;
use super::moves::{self, Carried, Moved, Moving, Plan, Sandbox, KEEP_DAYS, SPARE_BYTES};
use super::Kind;
use crate::docker::{self, Target};
use crate::logfile::Log;
use crate::sandbox::MOVED_SUFFIX;
use crate::ui;
use crate::util::{bail, Fail, Result};

/// A volume cloned block by block is done in seconds; one written out in full (ext4) is as slow as its disk.
const CLONE_LIMIT: Duration = Duration::from_secs(4 * 60 * 60);

/// A sandbox's image is some gigabytes of layers, written out once on this PC's disk.
const UNPACK_LIMIT: Duration = Duration::from_secs(60 * 60);

/// One volume into the other, and both listed after: how many files and folders, or where the two lists part.
/// Sockets are left out, as in a move's own list (moves.rs): they are of a process that is gone.
const CLONE: &str = r#"set -e
cp -a --reflink=auto /from/. /to/
list() { cd "$1" && find . -xdev ! -type s \( -type d -printf 'd %m %U:%G %p\n' -o -printf '%y %s %m %U:%G %p\n' \) | LC_ALL=C sort >"$2"; }
list /from /tmp/from & list /to /tmp/to; wait
cmp /tmp/from /tmp/to >&2
wc -l </tmp/to"#;

/// The engine's own daemon, the one everything on this PC reaches.
fn main_daemon() -> Result<Target> {
    super::reach()
        .map(Target::Intentic)
        .ok_or_else(|| Fail("the intentic engine is not installed on this device.".to_string()))
}

/// What the person agrees to.
fn consequence(plan: &Plan, others: &[String], from: Daemon) -> String {
    let from = from.id();
    let mut said = if plan.sandboxes.is_empty() {
        "No sandbox of this device is on it, so there is nothing to carry over.".to_string()
    } else {
        let names: Vec<&str> = plan.sandboxes.iter().map(|s| s.slug.as_str()).collect();
        format!(
            "{} ({}, {}) go along: each is stopped while its files are copied, and started again after. {from} keeps its copy for {KEEP_DAYS} days.",
            moves::plural(names.len(), "sandbox", "sandboxes"),
            names.join(", "),
            moves::gigabytes(plan.bytes),
        )
    };
    if !others.is_empty() {
        let what = match others.len() {
            1 => "The other container on it stops and stays".to_string(),
            count => format!("The {count} other containers on it stop and stay"),
        };
        said.push_str(&format!(
            " {what} with {from}, back when the engine is: {}.",
            others.join(", ")
        ));
    }
    said
}

/// The running containers that are no part of what is carried. Pure.
fn others(running: &str, plan: &Plan) -> Vec<String> {
    let ours: Vec<&str> = plan
        .sandboxes
        .iter()
        .flat_map(|sandbox| {
            std::iter::once(sandbox.container.as_str())
                .chain(sandbox.companions.iter().map(|(name, _)| name.as_str()))
        })
        .collect();
    running
        .lines()
        .map(str::trim)
        .filter(|name| !name.is_empty() && !ours.contains(name))
        .map(str::to_string)
        .collect()
}

/// What the copies take: the images, and the volumes where the disk writes them out again. Pure.
fn space_needed(plan: &Plan, shares_blocks: bool) -> u64 {
    if !shares_blocks {
        return plan.bytes;
    }
    plan.sandboxes
        .iter()
        .map(|sandbox| sandbox.image_bytes)
        .sum()
}

/// `ic engine daemon <to>` with the sandboxes taken along. False when the person said no.
pub fn run(from: Daemon, to: Daemon, build: Option<&Path>, yes: bool) -> Result<bool> {
    let source = main_daemon()?;
    if !moves::answers(&source) {
        bail!("the engine does not answer, so the sandboxes on it cannot be read. `ic engine start` first, or `--leave` to change the daemon without them.");
    }
    let log = Log::create_named("engine", "daemon")?;
    log.line(&format!("{} to {}", from.id(), to.id()));
    let plan = moves::plan(&source, None, "the intentic engine", &log)?;
    if let Some((slug, kept_by)) = plan.left_alone.first() {
        bail!("{slug} is kept by ic on {kept_by}, which this one cannot make again on the other daemon. Remove it there first, or `--leave` to change the daemon without any sandbox.");
    }
    let running = docker::capture_on(
        &source,
        &["ps", "--format", "{{.Names}}"],
        docker::READ_LIMIT,
    )?;
    let disk = super::engine_disk().map_err(Fail)?;
    let needed = space_needed(&plan, disk.shares_blocks).saturating_add(SPARE_BYTES);
    if !plan.sandboxes.is_empty() && disk.free < needed {
        bail!(
            "the copies need about {} free, and the engine has {} left to write. Free some space, then try again.",
            moves::gigabytes(needed),
            moves::gigabytes(disk.free),
        );
    }
    let question = format!("Run the intentic engine on {}?", to.id());
    let others = others(&running.stdout, &plan);
    if !ui::confirm(&question, &consequence(&plan, &others, from), yes)? {
        return Ok(false);
    }
    ui::begin(
        &format!("put the intentic engine on {}", to.id()),
        vec![],
        None,
    );
    if plan.sandboxes.is_empty() {
        ui::step("daemon", &format!("starting the engine on {}…", to.id()));
        super::set_daemon(to, build).map_err(Fail)?;
        return Ok(true);
    }
    carry_all(&source, &plan, from, to, build, &log)?;
    Ok(true)
}

fn carry_all(
    source: &Target,
    plan: &Plan,
    from: Daemon,
    to: Daemon,
    build: Option<&Path>,
    log: &Log,
) -> Result<()> {
    let started = moves::now_ms();
    moves::update_journal(|journal| {
        journal.moving = Some(Moving {
            pid: std::process::id(),
            to: to.id().to_string(),
            started,
            heartbeat: started,
            from: Some(from.id().to_string()),
            log: Some(log.path.display().to_string()),
            progress: Some(Vec::new()),
        })
    })?;
    let mut locks = Vec::new();
    for sandbox in &plan.sandboxes {
        locks.push(crate::sandbox::lock::hold_for_person(&sandbox.slug)?);
    }
    // Each channel record as it was: making the sandbox again rewrites it.
    let records: Vec<_> = plan
        .sandboxes
        .iter()
        .filter_map(|sandbox| {
            Some((
                sandbox.slug.clone(),
                crate::record::read(&sandbox.slug).ok()?,
            ))
        })
        .collect();
    let mut carried = Vec::new();
    if let Err(Fail(reason)) = carry(source, plan, to, build, &mut carried, log) {
        log.line(&format!("stopped: {reason}"));
        ui::step(
            "undo",
            &format!(
                "it did not work out ({reason}): putting everything back on {}…",
                from.id()
            ),
        );
        let back = put_back(&carried, from, to, log);
        for (slug, record) in &records {
            let _ = crate::record::write(slug, record);
        }
        let (what, fix) = match back {
            Ok(()) => {
                moves::update_journal(|journal| journal.moving = None)?;
                (reason, format!("every sandbox is back on {} as it was. Log: {}", from.id(), log.path.display()))
            }
            // The entry stays, so the next ic that changes a sandbox finishes this.
            Err(Fail(again)) => (
                format!("{reason}\nand going back to {} did not work out either: {again}", from.id()),
                format!("`ic engine move --abort` puts every sandbox back once the engine starts. Log: {}", log.path.display()),
            ),
        };
        moves::say("", "failed", json!({ "reason": what }));
        bail!(
            "{}",
            ui::explain(
                &format!("the engine did not change to {}", to.id()),
                Some(&what),
                Some(&fix)
            )
        );
    }
    moves::update_journal(|journal| {
        moves::record_finished(journal, &carried, from.id(), to.id(), moves::now_ms())
    })?;
    moves::say(
        "",
        "done",
        json!({ "engine": Kind::Intentic.id(), "count": carried.len() }),
    );
    Ok(())
}

/// Everything that changes something, in order. What it did is in `carried`, and in the journal before it is done.
fn carry(
    source: &Target,
    plan: &Plan,
    to: Daemon,
    build: Option<&Path>,
    carried: &mut Vec<Carried>,
    log: &Log,
) -> Result<()> {
    if let Some(build) = build {
        super::install_engined(build).map_err(Fail)?;
    }
    ui::step("beside", &format!("starting {} beside it…", to.id()));
    let beside = super::beside(to).map_err(Fail)?;
    let target = beside.target();
    let count = plan.sandboxes.len();
    for (index, sandbox) in plan.sandboxes.iter().enumerate() {
        moves::say(
            &sandbox.slug,
            "begin",
            json!({ "index": index, "count": count, "bytes": sandbox.image_bytes }),
        );
        bring_images(source, target, &sandbox.images, &sandbox.slug, log)?;
        unpack(target, &sandbox.images, &sandbox.slug, log);
    }
    let mut companions = Vec::new();
    for sandbox in &plan.sandboxes {
        log.section(&format!("carrying {}", sandbox.slug));
        ui::step(
            "copy",
            &format!("{}: stopped, copying its files…", sandbox.slug),
        );
        carried.push(Carried::new(sandbox));
        let Some(carry) = carried.last_mut() else {
            continue;
        };
        let images = moves::set_aside(sandbox, source, carry)?;
        bring_images(source, target, &images, &sandbox.slug, log)?;
        companions.push(images);
        clone_volumes(sandbox, source, target, to, carry, log)?;
    }
    beside.end();
    log.line(&format!("{} ended beside the engine", to.id()));
    ui::step("daemon", &format!("starting the engine on {}…", to.id()));
    super::set_daemon(to, None).map_err(Fail)?;
    log.line(&format!("the engine runs {}", to.id()));
    let target = main_daemon()?;
    for ((sandbox, images), carry) in plan.sandboxes.iter().zip(&companions).zip(carried) {
        ui::step("start", &format!("{}: starting…", sandbox.slug));
        moves::bring_up(sandbox, images, &target, to.id(), carry)?;
        log.line(&format!("{} runs on {}", sandbox.slug, to.id()));
    }
    Ok(())
}

/// `images` on `target` as they are on `source`, over the two daemons' own sockets. A containerd store that never had an
/// image's layers in their packed form saves one without them (moves.rs `carry_images`), so one that did not arrive
/// whole is fetched from where it came from.
fn bring_images(
    source: &Target,
    target: &Target,
    images: &[String],
    slug: &str,
    log: &Log,
) -> Result<()> {
    let missing = |images: &[String]| -> Vec<String> {
        images
            .iter()
            .filter(|image| !moves::same_image(source, target, image))
            .cloned()
            .collect()
    };
    let wanted = missing(images);
    if wanted.is_empty() {
        return Ok(());
    }
    moves::say(slug, "image", json!({ "images": wanted }));
    if let Err(Fail(reason)) = moves::stream_images(source, target, &wanted, slug, log) {
        log.line(&format!("{}: {reason}", wanted.join(", ")));
    }
    for image in missing(&wanted) {
        let fetched = moves::repo_digest(source, &image)
            .is_some_and(|digest| moves::pull_as(target, &digest, &image, slug, log));
        if !fetched || !moves::same_image(source, target, &image) {
            bail!("{image} did not arrive whole on the other daemon.");
        }
    }
    Ok(())
}

/// `images` unpacked on `target` while their sandbox still runs: engined unpacks a loaded image for the first container
/// made from it, minutes for a sandbox's, which it would otherwise be down for. One that will not unpack says so where
/// its own container is made.
fn unpack(target: &Target, images: &[String], slug: &str, log: &Log) {
    let name = moves::helper_name(slug, "unpack");
    for image in images {
        ui::step("unpack", &format!("{slug}: unpacking {image}…"));
        let _ = docker::capture_on(target, &["rm", "-f", &name], docker::READ_LIMIT);
        let args = ["create", "--name", &name, "--entrypoint", "true", image];
        let since = Instant::now();
        let made = moves::beating(|| docker::capture_on(target, &args, UNPACK_LIMIT));
        log.line(&match made {
            Ok(ran) if ran.code == Some(0) => {
                format!("{image}: unpacked in {} s", since.elapsed().as_secs())
            }
            Ok(ran) => format!("{image}: not unpacked: {}", moves::last_words(&ran.stderr)),
            Err(Fail(reason)) => format!("{image}: not unpacked: {reason}"),
        });
        let _ = docker::capture_on(target, &["rm", "-f", &name], docker::READ_LIMIT);
    }
}

/// Where a daemon keeps a volume's files, in the engine's distro.
fn folder_of(on: &Target, volume: &str) -> Result<String> {
    let ran = docker::capture_on(
        on,
        &["volume", "inspect", "--format", "{{.Mountpoint}}", volume],
        docker::READ_LIMIT,
    )?;
    let folder = ran.stdout.trim();
    if ran.code != Some(0) || !folder.starts_with('/') {
        bail!("could not read where {volume} is kept: {}", ran.stderr);
    }
    Ok(folder.to_string())
}

/// The sandbox's volumes made on `target` and filled there by one container of `source`'s, which sees both folders.
fn clone_volumes(
    sandbox: &Sandbox,
    source: &Target,
    target: &Target,
    to: Daemon,
    carry: &mut Carried,
    log: &Log,
) -> Result<()> {
    let slug = &sandbox.slug;
    let image = &sandbox.images[0];
    let helper = moves::helper_name(slug, "clone");
    for (volume, _) in &sandbox.volumes {
        moves::prepare_volume(source, target, to.id(), slug, volume, image, carry)?;
        moves::keep_progress(carry)?;
        moves::say(slug, "volume", json!({ "volume": volume }));
        let from = format!("{}:/from:ro", folder_of(source, volume)?);
        let into = format!("{}:/to", folder_of(target, volume)?);
        let _ = docker::capture_on(source, &["rm", "-f", &helper], docker::READ_LIMIT);
        // Privileged: a Docker engine's own data has overlay layers in it, whose `trusted.*` attributes and whiteout
        // devices nobody else may read or write.
        let args = [
            "run",
            "--rm",
            "--name",
            &helper,
            "--privileged",
            "--network",
            "none",
            "--log-driver",
            "none",
            "-v",
            &from,
            "-v",
            &into,
            "--entrypoint",
            "sh",
            image,
            "-c",
            CLONE,
        ];
        let ran = moves::beating(|| docker::capture_on(source, &args, CLONE_LIMIT))?;
        if ran.code != Some(0) {
            let _ = docker::capture_on(source, &["rm", "-f", &helper], docker::READ_LIMIT);
            bail!(
                "{volume} was not copied whole: {}",
                moves::last_words(&ran.stderr)
            );
        }
        log.line(&format!("{volume}: {} files match", ran.stdout.trim()));
        carry.volumes.push(volume.clone());
        moves::keep_progress(carry)?;
    }
    Ok(())
}

/// The engine back on `from` with every sandbox running there again, whatever of the way to `to` was done; then what was
/// made on `to` removed. What cannot be stays written down as made, for the next switch to replace.
fn put_back(carried: &[Carried], from: Daemon, to: Daemon, log: &Log) -> Result<()> {
    if super::daemon().map_err(Fail)?.daemon != from {
        super::set_daemon(from, None).map_err(Fail)?;
    }
    let source = main_daemon()?;
    if !moves::answers(&source) {
        super::start().map_err(Fail)?;
    }
    for carry in carried.iter().rev() {
        moves::undo(carry, &source, None, to.id(), log);
    }
    if carried.iter().any(Carried::made_anything) {
        match super::beside(to) {
            Ok(beside) => {
                for carry in carried.iter().rev() {
                    moves::remove_made(carry, beside.target(), to.id(), log);
                }
            }
            Err(reason) => log.line(&format!("{} keeps what was made there: {reason}", to.id())),
        }
    }
    Ok(())
}

/// The two daemons an entry of the journal is between; None for a move between engines.
pub(super) fn between(moving: &Moving) -> Option<(Daemon, Daemon)> {
    Some((
        Daemon::parse(moving.from.as_deref()?)?,
        Daemon::parse(&moving.to)?,
    ))
}

/// A switch whose ic was killed, taken back. Answers what became of it.
pub(super) fn recover(moving: &Moving, from: Daemon, to: Daemon, log: &Log) -> Result<String> {
    let carried = moving.progress.clone().unwrap_or_default();
    let mut locks = Vec::new();
    for carry in &carried {
        if let Ok(lock) = crate::sandbox::lock::hold_for_person(carry.slug()) {
            locks.push(lock);
        }
    }
    put_back(&carried, from, to, log)?;
    Ok(format!(
        "rolled back: the engine is on {}, and so is every sandbox",
        from.id()
    ))
}

/// `ic engine daemon <to> --leave`: the daemon changed and nothing carried. What a switch away from `to` left there is
/// what this device has now, so it takes its names back and runs.
pub fn leave(to: Daemon, build: Option<&Path>) -> Result<()> {
    super::set_daemon(to, build).map_err(Fail)?;
    let on = main_daemon()?;
    for moved in moves::load_journal()
        .moved
        .iter()
        .filter(|moved| !moved.removed && moved.from == to.id())
    {
        for copy in &moved.containers {
            let Some(name) = copy.strip_suffix(MOVED_SUFFIX) else {
                continue;
            };
            let back = moves::give_back(&on, name, copy).and_then(|given| {
                if given {
                    moves::run_on(&on, &["start", name], Duration::from_secs(120))?;
                }
                Ok(())
            });
            if let Err(Fail(reason)) = back {
                ui::warn(&format!(
                    "{name} is on {} and did not start: {reason}",
                    to.id()
                ));
            }
        }
        moves::update_journal(|journal| {
            for entry in journal.moved.iter_mut() {
                if entry.slug == moved.slug && entry.at == moved.at {
                    entry.removed = true;
                }
            }
        })?;
    }
    Ok(())
}

/// The copies in `due` that a switch left on a daemon, removed, with the images and the build cache only they had a use
/// for. Answers which are gone. An engine that is down is left down: another day does as well.
pub(super) fn clean_up(due: &[Moved]) -> Vec<(String, u64)> {
    let mut gone = Vec::new();
    for on in [Daemon::Dockerd, Daemon::Engined] {
        let kept: Vec<&Moved> = due.iter().filter(|moved| moved.from == on.id()).collect();
        if kept.is_empty() {
            continue;
        }
        match clear(on, &kept) {
            Ok(()) => gone.extend(kept.iter().map(|moved| (moved.slug.clone(), moved.at))),
            Err(Fail(reason)) => ui::note(&format!(
                "the copies {} kept are not removed yet: {reason}",
                on.id()
            )),
        }
    }
    gone
}

fn clear(on: Daemon, kept: &[&Moved]) -> Result<()> {
    let engine = main_daemon()?;
    let elsewhere = super::in_use() != Kind::Intentic;
    if elsewhere {
        super::start().map_err(Fail)?;
    }
    if !moves::answers(&engine) {
        bail!("the engine is not running");
    }
    let left = super::daemon().map_err(Fail)?.daemon != on;
    let beside = if left {
        Some(super::beside(on).map_err(Fail)?)
    } else {
        None
    };
    let target = beside.as_ref().map_or(&engine, |beside| beside.target());
    for moved in kept {
        moves::remove_copies(target, moved);
        ui::quiet(&format!(
            "removed the copy of {} that {} kept.",
            moved.slug,
            on.id()
        ));
    }
    if left {
        if let Err(reason) = moves::cleanup_intentic_leftovers(target, on.id(), true, true) {
            ui::note(&format!("{}'s unused images stay: {reason}", on.id()));
        }
        let _ = docker::capture_on(
            target,
            &["builder", "prune", "-af"],
            Duration::from_secs(600),
        );
    }
    drop(beside);
    if elsewhere {
        let _ = super::rest("not in use: this device's sandboxes are on Docker Desktop");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sandbox::DIND_PREFIX;

    fn sandbox(slug: &str, images: u64) -> Sandbox {
        Sandbox::for_test(slug, images)
    }

    fn plan(sandboxes: Vec<Sandbox>) -> Plan {
        Plan {
            sandboxes,
            left_alone: Vec::new(),
            bytes: 50_000_000_000,
        }
    }

    #[test]
    fn a_disk_that_shares_blocks_needs_room_for_the_images_only() {
        let plan = plan(vec![sandbox("a", 8), sandbox("b", 3)]);
        assert_eq!(space_needed(&plan, true), 11);
        assert_eq!(space_needed(&plan, false), 50_000_000_000);
    }

    #[test]
    fn what_stays_behind_is_named() {
        let plan = plan(vec![sandbox("a", 8)]);
        let beside = format!("{DIND_PREFIX}a");
        let running = format!("intentic-sandbox-a\npostgres\n\n{beside}\nweb\n");
        let others = others(&running, &plan);
        assert_eq!(others, ["postgres", "web"]);
        let said = consequence(&plan, &others, Daemon::Dockerd);
        assert!(said.contains("1 sandbox (a, 50.0 GB)"), "{said}");
        assert!(
            said.contains("The 2 other containers on it stop and stay with dockerd, back when the engine is: postgres, web."),
            "{said}"
        );
        let none = consequence(&self::plan(vec![]), &[], Daemon::Dockerd);
        assert!(none.contains("nothing to carry"), "{none}");
    }

    #[test]
    fn only_a_switch_between_daemons_is_one() {
        let moving = |from: Option<&str>, to: &str| Moving {
            pid: 1,
            to: to.to_string(),
            started: 1,
            heartbeat: 1,
            from: from.map(str::to_string),
            log: None,
            progress: None,
        };
        assert_eq!(
            between(&moving(Some("dockerd"), "engined")),
            Some((Daemon::Dockerd, Daemon::Engined))
        );
        assert_eq!(between(&moving(Some("dockerDesktop"), "intentic")), None);
        assert_eq!(between(&moving(None, "intentic")), None);
    }
}
