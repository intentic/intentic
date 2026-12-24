use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::time::Duration;

use serde_json::{json, Value};

use crate::docker;
use crate::logfile::{intentic_home, Log};
use crate::record::{self, ChannelRecord, Pin};
use crate::sandbox::labels;
use crate::sandbox::lock::{self, Wait};
use crate::sandbox::side::{self, Adoption, Keeper, Side};
use crate::sandbox::superseded::{self, Swept};
use crate::sandbox::{backup, container_of, live_slugs, mirror, now_ms, parked_of, trash};
use crate::ui;
use crate::util::{bail, Fail, Result};

/* Reclaim unused images/builds/pins under sandbox locks; never directly delete volumes. Archive stale/report-only records for 90 days.
 * The releases updates leave with no tag go by a rule of their own (superseded.rs).
 * Prune build cache no build has used in a week, then the least recently used above a cap (engine-wide, so under no
 * lock: BuildKit keeps what a build holds).
 * Unclaimed volumes enter removal trash in unattended runs, retaining the seven-day undo window.
 * Remove backups only for sandboxes gone 30 days or already backed up by their current side; never remove a live sandbox's only copy. */

/// The image families ic builds or pins per sandbox: `<prefix><slug>:<tag>`.
const FAMILIES: [&str; 3] = [
    "intentic-sandbox-rollback-",
    "intentic-sandbox-dev-env-",
    "intentic-sandbox-env-",
];

/// The volume families a sandbox's data lives in, the run contract's three, the Windows deploy target's and its Nix store.
const VOLUME_FAMILIES: [&str; 5] = [
    "intentic-workspace-",
    "intentic-history-",
    "intentic-docker-",
    "intentic-dind-docker-",
    crate::sandbox::nix_store::PREFIX,
];

/// The sandbox network's prefix (sandboxNames().network).
const NETWORK_PREFIX: &str = "intentic-workspace-";

const DAY_MS: u64 = 24 * 60 * 60 * 1000;
/// How long `records-archive/` keeps a record.
const ARCHIVE_KEEP_MS: u64 = 90 * DAY_MS;
/// How long this side keeps the backups of a sandbox that is gone.
const BACKUP_KEEP_MS: u64 = 30 * DAY_MS;
/// How much newer the keeping side's backup must be than this side's before this side's counts as a stale duplicate:
/// the two moments are read off two clocks.
const BACKUP_CLOCK_MARGIN_MS: u64 = 60 * 60 * 1000;

/// How long build cache must have gone unused before tidy prunes it: a week. An overlay rebuild reuses a step's cache
/// only while everything before it is unchanged, and every step's key chains from its FROM, so the cache of a build on a
/// base a newer release has since replaced matches no later build. What a rebuild does reuse (a build retried after a
/// failure, a recipe edited while its environment is worked on, a second sandbox with the same recipe on the same base)
/// was used within days, and a stage on a base of its own in a multi-stage recipe is used, so kept fresh, by every
/// rebuild. A week keeps all of that, and anyone else's recent builds on this engine, whose cache cannot be told from
/// ours. Nothing else took it before the disk ran short (engine/disk.rs): rog held 39.45 GB, all of it reclaimable
/// (2026-11).
const BUILD_CACHE_UNUSED_HOURS: u64 = 7 * 24;

/// How long a cache mount (`RUN --mount=type=cache`: apt's archives, npm's tarballs, a recipe's toolchain download) must
/// have gone unused before tidy prunes it: thirty days, not the week's. A cache mount is touched only when the step that
/// mounts it RUNS, which is when its layer missed; while the layer hits, the mount ages. So a week's bound took exactly
/// the caches the next miss needed: on rog, 2026-11-19, a dev rebuild found the Android SDK's 8.6 GB mount and Flutter's
/// 2.5 GB gone and downloaded both again (270 s and 151 s), after a week of builds whose layers had all hit. Unlike a
/// layer, a cache mount stays useful across a new base: its key is its id, not the chain of steps above it.
const BUILD_CACHE_MOUNT_UNUSED_HOURS: u64 = 30 * 24;

/// The record types the week's rule prunes, one prune each: `docker builder prune` takes one value per filter key, and
/// only buildx knows `type!=`. Cache mounts get [`BUILD_CACHE_MOUNT_UNUSED_HOURS`] instead; frontend and internal records
/// a prune without --all never takes.
const WEEK_RECORD_TYPES: [&str; 3] = ["regular", "source.local", "source.git.checkout"];
const CACHE_MOUNT: &str = "exec.cachemount";

/// The most build cache no image shares that tidy leaves once the week's rule has run, least recently used going first
/// above it, as the CI hosts keep theirs (_devices/machine/src/ci-fleet/prune/prune.ts). The week alone bounds nothing on an
/// engine that builds daily: every overlay rebuild onto a new base writes a fresh chain of the recipe's steps, and on rog
/// (2026-11-18) a dev sandbox's Android/Flutter environment rebuilt four times in five days left 85.81 GB of private,
/// reclaimable cache, every record used within the week, so the week's prune took 0 B of it. BuildKit counts only the
/// records no image shares toward the cap and removes them one at a time, oldest use first, so the newest build and the
/// cache mounts it used stay warm; at this cap that day's prune would take 45.8 GB.
const BUILD_CACHE_MAX_BYTES: u64 = 40_000_000_000;

/// The longest the build cache read or prune may take, so a builder that does not answer cannot hold the daily round.
const BUILD_CACHE_LIMIT: Duration = Duration::from_secs(600);

/// The sandbox an image of ours belongs to, and whether it is a rollback pin. Only the tags ic itself writes (twelve hex
/// characters of an id or a recipe hash, and `env-` before them for the environment build pinned beside a base) count: a
/// tag a person made under the same name is theirs to remove. Pure.
pub fn owner_of(reference: &str) -> Option<(String, bool)> {
    let (repository, tag) = reference.rsplit_once(':')?;
    let pinned_env = tag.strip_prefix("env-");
    let id = pinned_env.unwrap_or(tag);
    if id.len() != 12 || !id.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    FAMILIES.iter().find_map(|prefix| {
        let rollback = prefix.contains("rollback");
        repository
            .strip_prefix(prefix)
            .filter(|slug| !slug.is_empty() && (rollback || pinned_env.is_none()))
            .map(|slug| (slug.to_string(), rollback))
    })
}

/// Whether an image of a sandbox that still exists is still of use: what its containers run (live or parked), a
/// rollback target the record (or the pre-swap record) names, or the build a prepare left waiting. Pure.
pub fn in_use(reference: &str, id: &str, used_ids: &[String], named: &[String]) -> bool {
    used_ids.iter().any(|used| used == id) || named.iter().any(|name| name == reference)
}

/// The sandbox a data volume belongs to. A runner's volumes are never tidy's: a runner is its parent sandbox's to
/// remove. Pure.
pub fn volume_slug(volume: &str) -> Option<&str> {
    VOLUME_FAMILIES
        .iter()
        .find_map(|prefix| volume.strip_prefix(prefix))
        .filter(|slug| !slug.is_empty() && !slug.starts_with("runner-"))
}

/// The volumes and network one sandbox left with nothing claiming them, and the side its labels name, when they do.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Orphan {
    pub slug: String,
    pub volumes: Vec<String>,
    pub network: Option<String>,
    pub side: Option<Side>,
}

/// Group the volumes (`name`, the `dev.intentic.side` label or empty) and networks no live or trashed sandbox claims by
/// the sandbox they belong to. Pure.
pub fn orphans(
    volumes: &[(String, String)],
    networks: &[String],
    known: &dyn Fn(&str) -> bool,
) -> Vec<Orphan> {
    let mut sets: BTreeMap<String, Orphan> = BTreeMap::new();
    for (volume, label) in volumes {
        let Some(slug) = volume_slug(volume).filter(|slug| !known(slug)) else {
            continue;
        };
        let set = sets.entry(slug.to_string()).or_insert_with(|| Orphan {
            slug: slug.to_string(),
            volumes: Vec::new(),
            network: None,
            side: None,
        });
        set.volumes.push(volume.clone());
        if set.side.is_none() {
            set.side = Side::parse(label);
        }
    }
    for network in networks {
        let Some(slug) = network
            .strip_prefix(NETWORK_PREFIX)
            .filter(|slug| !slug.is_empty() && !slug.starts_with("runner-") && !known(slug))
        else {
            continue;
        };
        sets.entry(slug.to_string())
            .or_insert_with(|| Orphan {
                slug: slug.to_string(),
                volumes: Vec::new(),
                network: None,
                side: None,
            })
            .network = Some(network.clone());
    }
    sets.into_values().collect()
}

/// What an unattended tidy does with an orphan set: trash it when nothing claims it and no other side's label names
/// it; a set with no volumes (a network alone) has nothing to keep. Pure.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum OrphanFate {
    Trash,
    /// This side's home still holds its record: its sandbox is known here, if gone; the record goes first.
    Recorded,
    /// Another side made these volumes: that side's tidy decides.
    OtherSide(Side),
    /// Only a network, which holds nothing: named.
    NetworkOnly,
}

pub fn orphan_fate(orphan: &Orphan, recorded: bool, here: &Side) -> OrphanFate {
    if orphan.volumes.is_empty() {
        return OrphanFate::NetworkOnly;
    }
    if recorded {
        return OrphanFate::Recorded;
    }
    match &orphan.side {
        Some(side) if !side.same(here) => OrphanFate::OtherSide(side.clone()),
        _ => OrphanFate::Trash,
    }
}

/// A record that holds nothing but a report key (the key, its platform, its stamps): the kind an older `ic sandbox
/// list` made for every container on the engine, the other side's included. Pure.
pub fn report_only(record: &ChannelRecord) -> bool {
    let bare = ChannelRecord {
        report_key: None,
        report_platform: None,
        written: None,
        side: None,
        held: false,
        asleep: false,
        wake_at: None,
        alarm_woke_at: None,
        wake_cost: None,
        ..record.clone()
    };
    bare == ChannelRecord::default()
}

/// Whether an archived record is past its keeping, by the moment it was archived (its file's modified time). Pure.
pub fn archive_expired(archived_at: u64, now: u64) -> bool {
    now.saturating_sub(archived_at) >= ARCHIVE_KEEP_MS
}

/// Where a sandbox this side holds backups of stands.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Standing {
    /// Its container is here, and this side keeps it (or adopts it while its keeper is silent).
    Ours,
    /// Its container is here, and another side keeps it.
    Theirs(Side),
    /// Docker would not say whose it is.
    Unknown,
    /// In the trash: it may yet come back.
    Trashed,
    /// No container, no trash entry, no record in this home.
    Gone,
}

/// What becomes of this side's backups of one sandbox, and why: the reason is said for both answers, and logged.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum BackupFate {
    Keep(String),
    Remove(String),
}

/// The rule for this side's backups (the audit's item 17). A backup of a live sandbox goes only when the side that
/// keeps it has backed it up since, so it is never the only copy; one of a sandbox gone goes once it has been gone 30
/// days, counted from the later of its record's archiving and this side's last backup of it (a backup proves the
/// sandbox was there). `ours_last` is this side's last backup, `keepers_last` what the keeping side's `backup.json`
/// says (its side and moment). Pure.
pub fn backup_fate(
    standing: &Standing,
    ours_last: Option<u64>,
    keepers_last: Option<(Side, u64)>,
    archived_at: Option<u64>,
    now: u64,
) -> BackupFate {
    match standing {
        Standing::Ours => BackupFate::Keep("this side keeps the sandbox".to_string()),
        Standing::Unknown => BackupFate::Keep("docker would not say whose the sandbox is".to_string()),
        Standing::Trashed => BackupFate::Keep("the sandbox is in the trash and may come back".to_string()),
        Standing::Theirs(keeper) => match keepers_last {
            Some((side, at))
                if side.same(keeper)
                    && at > ours_last.unwrap_or(0).saturating_add(BACKUP_CLOCK_MARGIN_MS) =>
            {
                BackupFate::Remove(format!(
                    "{} keeps the sandbox and backed it up at {}, after this side's last backup{}: this copy is a stale duplicate",
                    keeper.name(),
                    crate::util::utc_minute(at),
                    ours_last
                        .map(|ours| format!(" ({})", crate::util::utc_minute(ours)))
                        .unwrap_or_default()
                ))
            }
            _ => BackupFate::Keep(format!(
                "{} keeps the sandbox and has not backed it up since this side did",
                keeper.name()
            )),
        },
        Standing::Gone => {
            let since = [archived_at, ours_last].into_iter().flatten().max();
            match since {
                Some(since) if now.saturating_sub(since) >= BACKUP_KEEP_MS => {
                    BackupFate::Remove(format!(
                        "the sandbox has been gone since at least {} (more than 30 days)",
                        crate::util::utc_minute(since)
                    ))
                }
                Some(since) => BackupFate::Keep(format!(
                    "the sandbox has been gone only since {}; its backups are kept 30 days",
                    crate::util::utc_minute(since)
                )),
                None => BackupFate::Keep(
                    "nothing says when the sandbox went, so its backups are kept".to_string(),
                ),
            }
        }
    }
}

/// The moment a file was last modified, in epoch milliseconds.
fn modified_ms(path: &Path) -> Option<u64> {
    std::fs::metadata(path)
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|at| at.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|since| since.as_millis() as u64)
}

fn archive_dir() -> std::path::PathBuf {
    intentic_home().join("records-archive")
}

/// Move a record (and its pre-swap copy) into the archive, dated now: its modified time is when it was archived,
/// which is what the archive's 90 days and a gone sandbox's backups count from (a rename alone keeps the time the
/// record was last written, which can be long before its sandbox went). True when the record moved.
fn archive_record(slug: &str) -> bool {
    let _ = std::fs::create_dir_all(archive_dir());
    let target = archived(slug);
    let moved = |from: &Path, to: &Path| {
        if std::fs::rename(from, to).is_err() {
            return false;
        }
        if let Ok(file) = std::fs::OpenOptions::new().write(true).open(to) {
            let _ = file.set_modified(std::time::SystemTime::now());
        }
        true
    };
    let went = moved(&record::record_path(slug), &target);
    moved(
        &record::before_path(slug),
        &target.with_extension("channel.before"),
    );
    went
}

/// Where a gone sandbox's record is kept.
fn archived(slug: &str) -> std::path::PathBuf {
    archive_dir().join(format!("sandbox-{slug}.channel"))
}

/// What one tidy found and did, for the person and for `--json`.
#[derive(Default)]
struct Tally {
    images: Vec<String>,
    /// The sandboxes another ic run holds.
    busy: Vec<String>,
    /// The sandboxes something could not be told about, and what.
    untold: Vec<(String, String)>,
    adopted: Vec<(String, Adoption)>,
    dangling: usize,
    superseded: Swept,
    records: Vec<String>,
    records_pruned: usize,
    orphan_volumes: Vec<String>,
    orphan_networks: Vec<String>,
    trashed_sets: Vec<String>,
    other_sides: Vec<(String, Side)>,
    backups: Vec<(String, String, u64)>,
    /// Repositories from before one backup was all one kept, trimmed to their newest snapshot: the bytes given back.
    trimmed: Vec<(String, u64)>,
    build_cache: BuildCache,
    /// Bytes of ic's own files nothing reads any more: downloads another way overtook, spools of runs that died.
    spent_files: u64,
}

impl Tally {
    fn left_busy(&mut self, slug: &str) {
        if !self.busy.iter().any(|one| one == slug) {
            self.busy.push(slug.to_string());
        }
    }

    fn left_untold(&mut self, slug: &str, why: &str) {
        if !self.untold.iter().any(|(one, _)| one == slug) {
            let first = why.lines().next().unwrap_or_default().trim();
            self.untold.push((slug.to_string(), first.to_string()));
        }
    }
}

/// The sandboxes docker names on this computer as the run began.
struct Known {
    live: Vec<String>,
    trashed: Vec<String>,
    /// Of the trash, those whose recovery window is over, for a dry run: a real one has deleted them by the time it
    /// looks at what they leave behind.
    overdue: Vec<String>,
}

impl Known {
    fn has(&self, slug: &str) -> bool {
        self.live.iter().chain(&self.trashed).any(|one| one == slug)
    }
}

/// What the build cache step did, or in a dry run would do.
#[derive(Clone, Debug, PartialEq, Eq)]
enum BuildCache {
    /// The bytes removed, or in a dry run about to be.
    Reclaimed(u64),
    /// Left as it is, and why: docker without buildx to measure with, a builder that did not answer, a failed prune.
    Skipped(String),
}

impl Default for BuildCache {
    fn default() -> Self {
        BuildCache::Reclaimed(0)
    }
}

/// `ic sandbox tidy [--dry-run] [--json] [--auto]`. Unattended (`--auto`, or no terminal: the machine agent's daily
/// round, or `ic sandbox fix --auto`'s repair) it also moves unclaimed volumes into the trash.
pub fn run(dry_run: bool, as_json: bool, auto: bool) -> Result<()> {
    let unattended = auto || !crate::tty::have_tty();
    let (tally, purged) = tidied(dry_run, unattended)?;
    if as_json {
        // allow(terminal-output): the --json answer, one line the machine agent's daily tidy reads.
        println!("{}", report(&tally, dry_run, &purged));
        return Ok(());
    }
    say(&tally, dry_run, &purged, unattended);
    Ok(())
}

/// The run itself: what was found and done, and the removed sandboxes whose recovery window was over.
fn tidied(dry_run: bool, unattended: bool) -> Result<(Tally, Vec<String>)> {
    docker::require_daemon()?;
    // The copies a move between engines left on the other engine, once their days are up (engine/moves.rs): they sit
    // where this tidy's own listing never looks, so they are named to the move's own cleanup instead.
    if !dry_run {
        // A move to another computer whose ic died halfway is settled first (device_move): its partial copy removed, or
        // the sandbox it stopped started again.
        crate::sandbox::device_move::recover();
        if let Err(crate::util::Fail(reason)) = crate::engine::moves::cleanup(false) {
            crate::ui::warn(&format!(
                "the copies an engine move left behind were not removed this time: {reason}"
            ));
        }
        // A move to another computer keeps the sandbox's whole copy here for a week, for a fast move back: not on a disk
        // that has run short, where the space is worth more than the speed (engine/moves.rs `release_device_copies`).
        if matches!(
            crate::checks::check_disk(),
            crate::checks::Outcome::Warn { .. } | crate::checks::Outcome::Fail { .. }
        ) {
            if let Err(crate::util::Fail(reason)) = crate::engine::moves::release_device_copies() {
                crate::ui::warn(&format!(
                    "the copies of sandboxes moved away were not removed for room this time: {reason}"
                ));
            }
        }
    }
    let Some(live) = live_slugs() else {
        bail!("{}", nothing_listed("sandboxes"));
    };
    let Some(trashed) = trashed_now(&live) else {
        bail!("{}", nothing_listed("removed sandboxes"));
    };
    // The trash's own overdue entries go first, as every other verb that touches sandboxes does. Nothing brings those
    // back, so a dry run names them before anything else.
    let purged = if dry_run { overdue() } else { trash::sweep() };
    let known = Known {
        live,
        trashed,
        overdue: if dry_run { purged.clone() } else { Vec::new() },
    };

    // A listing docker would not give is a failure, never an empty machine: read as empty, it reported "nothing to
    // clear" while the snapshotter was failing, and hid the volumes it should have named.
    let Some(listing) =
        docker::try_capture(&["images", "--format", "{{.Repository}}:{{.Tag}} {{.ID}}"])
    else {
        bail!("{}", nothing_listed("images"));
    };
    let side_label = format!("{{{{.Name}}}}\t{{{{.Label \"{}\"}}}}", labels::SIDE);
    let Some(volumes) = docker::try_capture(&["volume", "ls", "--format", &side_label]) else {
        bail!("{}", nothing_listed("volumes"));
    };
    let Some(networks) = docker::try_capture(&["network", "ls", "--format", "{{.Name}}"]) else {
        bail!("{}", nothing_listed("networks"));
    };
    let mut tally = Tally::default();
    let keepers = images(&mut tally, &listing, &known, dry_run);
    tally.dangling = dangling_builds(dry_run);
    // After the pins and the builds above, which hold the releases they were made on.
    tally.superseded = superseded::sweep(dry_run, &known.live);
    // After the images, whose removal can leave cache that backed them private, and so prunable.
    tally.build_cache = build_cache(dry_run);
    // An image fetched ahead that Docker got another way or no setup came for, the downloads of earlier engines, and the
    // layers an apply was reading when it was killed.
    tally.spent_files = crate::image_cache::sweep(dry_run)
        + crate::engine::sweep_cache(dry_run)
        + crate::sandbox::live_apply::spool::sweep(&intentic_home(), dry_run);
    records(&mut tally, &keepers, &known, dry_run);
    archive(&mut tally, dry_run);
    unclaimed(&mut tally, &volumes, &networks, &known, unattended, dry_run);
    backups(&mut tally, &known, dry_run);
    Ok((tally, purged))
}

/// The sandboxes in the trash; None when docker would not list its markers. A trash that reads as empty makes every
/// sandbox in it one that is gone, and takes the images a restore starts it from.
fn trashed_now(live: &[String]) -> Option<Vec<String>> {
    Some(
        trash::listed(live)?
            .into_iter()
            .map(|entry| entry.slug)
            .collect(),
    )
}

/// The sandboxes in the trash whose recovery window is over.
fn overdue() -> Vec<String> {
    let now = trash::now_secs();
    trash::list()
        .into_iter()
        .filter(|entry| entry.expired(now))
        .map(|entry| entry.slug)
        .collect()
}

/// The sandbox's lock, for as long as something of it is decided and removed: a swap in flight is about to name the
/// very build that looks unused. None, and noted, when another ic run holds it.
fn locked(tally: &mut Tally, slug: &str) -> Option<lock::Held> {
    match lock::hold(slug, Wait::Skip) {
        Ok(Some(held)) => return Some(held),
        Ok(None) => tally.left_busy(slug),
        Err(err) => tally.left_untold(slug, &err.0),
    }
    None
}

/// Whether no container and no trash entry stands for the sandbox now, asked under its lock: the listing this run began
/// with is minutes old by the time its things are looked at, and a setup, a restore or a removal ran in between.
fn still_gone(slug: &str) -> Result<bool> {
    let Some(live) = live_slugs() else {
        bail!("docker could not list the sandboxes");
    };
    if live.iter().any(|one| one == slug) {
        return Ok(false);
    }
    let Some(trashed) = trashed_now(&live) else {
        bail!("docker could not list the removed sandboxes");
    };
    Ok(!trashed.iter().any(|one| one == slug))
}

/// Who keeps a sandbox docker names. One in the trash is asked of the container it was stopped in, which has another
/// name there: read as nobody's, another side's removed sandbox would lose what a restore on that side goes back to.
fn keeper_of(slug: &str, known: &Known) -> Keeper {
    if known.live.iter().any(|one| one == slug) || !known.has(slug) {
        return side::keeper(slug);
    }
    let stamp = side::stamp_of(&format!("{}{slug}", trash::TRASH_PREFIX));
    side::keeper_from(&[stamp], &side::here())
}

/// Removes the images of ours nothing can use, one sandbox at a time. Answers who keeps each sandbox it asked about.
///
/// Which of the other side's images are still of use is in that side's record, not this one's: its own tidy decides
/// (side.rs), unless it has fallen silent and this run adopts the sandbox. A sandbox docker would not say the side of is
/// left alone too: deleting needs a yes, never a guess.
fn images(
    tally: &mut Tally,
    listing: &str,
    known: &Known,
    dry_run: bool,
) -> HashMap<String, Keeper> {
    let mut by_sandbox: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for line in listing.lines() {
        let Some((reference, _)) = line.split_once(' ') else {
            continue;
        };
        if let Some((slug, _)) = owner_of(reference) {
            by_sandbox
                .entry(slug)
                .or_default()
                .push(reference.to_string());
        }
    }
    let mut keepers: HashMap<String, Keeper> = HashMap::new();
    for (slug, references) in &by_sandbox {
        if known.has(slug) {
            let mut keeper = keeper_of(slug, known);
            if let Keeper::Elsewhere(side) = &keeper {
                if let Some(adoption) = side::lease(slug, side) {
                    tally.adopted.push((slug.clone(), adoption));
                    keeper = Keeper::Here;
                }
            }
            keepers.insert(slug.clone(), keeper.clone());
            if keeper != Keeper::Here {
                continue;
            }
        }
        if dry_run {
            drop_images(tally, slug, references, known, true);
        } else if let Some(_held) = locked(tally, slug) {
            drop_images(tally, slug, references, known, false);
        }
    }
    keepers
}

fn drop_images(tally: &mut Tally, slug: &str, references: &[String], known: &Known, dry_run: bool) {
    let removable = match unneeded(slug, references, known) {
        Ok(removable) => removable,
        Err(err) => return tally.left_untold(slug, &err.0),
    };
    for reference in removable {
        // Never -f: an image a container still uses is refused, which is the right answer for anything missed.
        if dry_run || docker::ok(&["rmi", &reference]) {
            tally.images.push(reference);
        }
    }
}

/// Which of a sandbox's images nothing can use. Of a sandbox that is gone, all of them; of one that is here, those that
/// none of its containers runs and none of its records names. Fails when any of that could not be told: a pin is the
/// only way back to the version before an update, and it looks just as unused when its record was not read.
fn unneeded(slug: &str, references: &[String], known: &Known) -> Result<Vec<String>> {
    if !known.has(slug) {
        return Ok(if still_gone(slug)? {
            references.to_vec()
        } else {
            Vec::new()
        });
    }
    let mut containers = vec![container_of(slug), parked_of(slug)];
    if !known.overdue.iter().any(|one| one == slug) {
        containers.push(format!("{}{slug}", trash::TRASH_PREFIX));
    }
    let mut used: Vec<String> = Vec::new();
    let mut holder: Option<String> = None;
    for container in containers {
        let Some(image) = docker::container_read(&container, "{{.Image}}").map_err(Fail)? else {
            continue;
        };
        used.push(image.trim().to_string());
        holder.get_or_insert(container);
    }
    let mut named: Vec<String> = Vec::new();
    // The build a live apply put into one of them is in use as much as the one it was created from.
    for applied in crate::sandbox::live_apply::applied::kept(slug)? {
        used.push(applied.image_id);
        named.push(applied.image);
    }
    let mut written = vec![record::read(slug)?];
    written.extend(record::read_before(slug)?);
    // The record on the sandbox's own volume too: an adopted sandbox's pins are named in its keeper's record.
    if let Some(container) = &holder {
        written.extend(mirror::volume_record(container)?);
    }
    for record in written {
        named.extend(record.targets().iter().flat_map(Pin::images));
        named.extend(record.staged);
        named.extend(record.current);
    }
    Ok(references
        .iter()
        .filter(|reference| {
            // Asked now, since a rebuild may have moved the tag; one docker names no image for is left as it is.
            docker::image_id(reference)
                .is_some_and(|id| !in_use(reference, id.trim(), &used, &named))
        })
        .cloned()
        .collect())
}

/// Archives the records of sandboxes that are gone, and those of another side's sandboxes that hold nothing but a report
/// key an older listing made. A record from before records named their side says from now on whose sandbox it describes,
/// so a run with Docker down no longer reads the other side's sandbox as one of its own (fix/mod.rs, own_records).
///
/// A record that is there but does not read is left as it is: it may name the only way back to an earlier version.
fn records(tally: &mut Tally, keepers: &HashMap<String, Keeper>, known: &Known, dry_run: bool) {
    for slug in recorded_here() {
        let slug = slug.as_str();
        if !known.has(slug) {
            if dry_run {
                tally.records.push(slug.to_string());
                continue;
            }
            let Some(_held) = locked(tally, slug) else {
                continue;
            };
            match still_gone(slug) {
                Ok(gone) => {
                    if gone && archive_record(slug) {
                        tally.records.push(slug.to_string());
                    }
                }
                Err(err) => tally.left_untold(slug, &err.0),
            }
            continue;
        }
        let record = match record::read(slug) {
            Ok(record) => record,
            Err(err) => {
                tally.left_untold(slug, &err.0);
                continue;
            }
        };
        let bare = report_only(&record);
        if !bare && record.side.is_some() {
            continue;
        }
        let whose = keepers
            .get(slug)
            .cloned()
            .unwrap_or_else(|| keeper_of(slug, known));
        let elsewhere = bare && matches!(whose, Keeper::Elsewhere(_));
        if dry_run {
            if elsewhere {
                tally.records.push(slug.to_string());
            }
            continue;
        }
        if !elsewhere && (record.side.is_some() || whose == Keeper::Unknown) {
            continue;
        }
        let Some(_held) = locked(tally, slug) else {
            continue;
        };
        // Read again: the run that held the lock a moment ago may have written it.
        let Ok(record) = record::read(slug) else {
            continue;
        };
        if elsewhere {
            if report_only(&record) && archive_record(slug) {
                tally.records.push(slug.to_string());
            }
        } else if record.side.is_none() {
            // The side docker names, not the one that looks after it for now: a keeper that has gone silent may be back.
            let side = match keeper_of(slug, known) {
                Keeper::Here => side::here().wire(),
                Keeper::Elsewhere(side) => side.wire(),
                Keeper::Unknown => continue,
            };
            let _ = record::write_file(
                &record::record_path(slug),
                &ChannelRecord {
                    side: Some(side),
                    ..record
                },
            );
        }
    }
}

/// Every sandbox this home holds a record of, whoever's it is and whether or not it reads.
fn recorded_here() -> Vec<String> {
    let mut slugs: Vec<String> = std::fs::read_dir(intentic_home())
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().to_string();
            name.strip_prefix("sandbox-")?
                .strip_suffix(".channel")
                .map(str::to_string)
        })
        .collect();
    slugs.sort();
    slugs
}

fn archive(tally: &mut Tally, dry_run: bool) {
    let now = now_ms();
    for entry in std::fs::read_dir(archive_dir())
        .into_iter()
        .flatten()
        .flatten()
    {
        let name = entry.file_name().to_string_lossy().to_string();
        // A real run has just put a newer record in its place.
        let replaced = |slug: &String| name.starts_with(&format!("sandbox-{slug}.channel"));
        if dry_run && tally.records.iter().any(replaced) {
            continue;
        }
        if modified_ms(&entry.path()).is_some_and(|at| archive_expired(at, now))
            && (dry_run || std::fs::remove_file(entry.path()).is_ok())
        {
            tally.records_pruned += 1;
        }
    }
}

/// Volumes and networks nothing claims: named, and in an unattended run the volumes this side made go into the trash.
fn unclaimed(
    tally: &mut Tally,
    volumes: &str,
    networks: &str,
    known: &Known,
    unattended: bool,
    dry_run: bool,
) {
    let volume_rows: Vec<(String, String)> = volumes
        .lines()
        .filter(|line| !line.trim().is_empty())
        .map(|line| {
            let (name, label) = line.split_once('\t').unwrap_or((line, ""));
            (name.trim().to_string(), label.trim().to_string())
        })
        .collect();
    let network_rows: Vec<String> = networks
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(str::to_string)
        .collect();
    let here = side::here();
    for orphan in orphans(&volume_rows, &network_rows, &|slug| known.has(slug)) {
        let slug = orphan.slug.as_str();
        tally.orphan_volumes.extend(orphan.volumes.iter().cloned());
        tally.orphan_networks.extend(orphan.network.iter().cloned());
        // A record a real run would have archived by now claims nothing in a dry one either.
        let recorded =
            record::record_path(slug).exists() && !tally.records.iter().any(|one| one == slug);
        match orphan_fate(&orphan, recorded, &here) {
            OrphanFate::Trash if unattended => {
                if dry_run {
                    tally.trashed_sets.push(slug.to_string());
                    continue;
                }
                let Some(_held) = locked(tally, slug) else {
                    continue;
                };
                // Looked at once more: a setup that made its volumes a moment ago has a container by now.
                match still_gone(slug) {
                    Ok(gone) => {
                        if gone && trash::adopt_orphan(slug) {
                            tally.trashed_sets.push(slug.to_string());
                        }
                    }
                    Err(err) => tally.left_untold(slug, &err.0),
                }
            }
            OrphanFate::OtherSide(side) => tally.other_sides.push((slug.to_string(), side)),
            _ => {}
        }
    }
}

/// Remove the overlay builds a rebuild left dangling, by the label every build ic makes carries (identity.rs), and
/// nothing else: a dangling image of anyone else's is theirs. The count is the listing before less the one after.
fn dangling_builds(dry_run: bool) -> usize {
    let filter = format!("label={}", crate::sandbox::identity::BASE_ID_LABEL);
    let count = || {
        docker::try_capture(&[
            "images",
            "-q",
            "--no-trunc",
            "--filter",
            "dangling=true",
            "--filter",
            &filter,
        ])
        .map(|ids| ids.lines().filter(|line| !line.trim().is_empty()).count())
    };
    let Some(before) = count() else {
        return 0;
    };
    if dry_run || before == 0 {
        return before;
    }
    docker::quiet(&["image", "prune", "-f", "--filter", &filter]);
    before.saturating_sub(count().unwrap_or(before))
}

/* PRUNE BUILD CACHE on the builder `docker build` uses: with buildx installed `docker builder prune` is buildx's prune of
 * the current builder (the one every overlay build runs on, recreate.rs build_overlay), without it the engine's own.
 * Build cache is nobody's data (engine/disk.rs says the same of its relief): the next build that wants it rebuilds it.
 * The prune is engine-wide, so it takes no sandbox's lock: BuildKit never removes a record a build holds, and the age
 * bound keeps whatever a build in flight could reach for. Without --all it also keeps frontend and internal records and
 * those shared with an image, which free nothing. A docker that cannot prune skips the step, never the tidy.
 *
 * A dry run cannot ask docker the same question. `docker buildx du --filter until=168h` ignores `until` (buildx turns it
 * into a prune's keep-duration, which du has no use for: with buildx 0.39, `until=1h` and `until=2000h` listed the same
 * records), and `docker system df` names all reclaimable cache whatever its age, of the engine's builder only, and walks
 * every volume first. So it reads every record (`docker buildx du --verbose`) and adds up those the prune would take by
 * the prune's own rule ([`stale_cache_bytes`]). Docker says "last used" in whole days between two days and two weeks, so
 * a bound of whole days is read exactly, to within the half hour it rounds by.
 *
 * The age rule is two: a week for layers and build contexts (one prune per type, [`WEEK_RECORD_TYPES`]), thirty days for
 * cache mounts ([`BUILD_CACHE_MOUNT_UNUSED_HOURS`] says why).
 *
 * Then the cap ([`BUILD_CACHE_MAX_BYTES`]): `--max-used-space` takes the least recently used of what is left until what
 * no image shares is under it. Layers go first (a prune filtered to `type=regular`, which BuildKit still measures against
 * the whole private cache), and only what that cannot bring under the cap comes out of the rest, cache mounts included:
 * an old chain of layers matches no later build, while a cache mount spares the next miss its download. A dry run adds
 * what both would take by BuildKit's own rule ([`over_cap_bytes`]). A docker too old for the flag keeps what the age
 * rule took. */
fn build_cache(dry_run: bool) -> BuildCache {
    if dry_run {
        return match cache_step(&["buildx", "du", "--verbose"]) {
            Ok(stdout) => BuildCache::Reclaimed(
                stale_cache_bytes(
                    &stdout,
                    BUILD_CACHE_UNUSED_HOURS,
                    BUILD_CACHE_MOUNT_UNUSED_HOURS,
                ) + over_cap_bytes(
                    &stdout,
                    BUILD_CACHE_UNUSED_HOURS,
                    BUILD_CACHE_MOUNT_UNUSED_HOURS,
                    BUILD_CACHE_MAX_BYTES,
                ),
            ),
            Err(why) => BuildCache::Skipped(why),
        };
    }
    let reclaimed = |args: &[&str]| {
        cache_step(args).map(|stdout| crate::engine::prune_reclaimed(&stdout).unwrap_or(0))
    };
    let mut aged = 0;
    for (at, (kind, hours)) in age_rules().into_iter().enumerate() {
        let (until, kind) = (format!("until={hours}h"), format!("type={kind}"));
        match reclaimed(&[
            "builder", "prune", "--force", "--filter", &until, "--filter", &kind,
        ]) {
            Ok(bytes) => aged += bytes,
            // The first prune answers for the builder: one that cannot prune at all skips the step.
            Err(why) if at == 0 => return BuildCache::Skipped(why),
            Err(_) => {}
        }
    }
    let cap = BUILD_CACHE_MAX_BYTES.to_string();
    let layers_first = reclaimed(&[
        "builder",
        "prune",
        "--force",
        "--max-used-space",
        &cap,
        "--filter",
        "type=regular",
    ])
    .unwrap_or(0);
    let rest = reclaimed(&["builder", "prune", "--force", "--max-used-space", &cap]).unwrap_or(0);
    BuildCache::Reclaimed(aged + layers_first + rest)
}

/// The age rule's prunes, in order: each record type and the hours it must have gone unused. Pure.
fn age_rules() -> Vec<(&'static str, u64)> {
    WEEK_RECORD_TYPES
        .iter()
        .map(|kind| (*kind, BUILD_CACHE_UNUSED_HOURS))
        .chain([(CACHE_MOUNT, BUILD_CACHE_MOUNT_UNUSED_HOURS)])
        .collect()
}

/// One bounded docker call of the build cache step: its stdout, or why it gave none.
fn cache_step(args: &[&str]) -> std::result::Result<String, String> {
    match docker::capture_bounded(args, BUILD_CACHE_LIMIT) {
        Ok(ran) if ran.timed_out => Err(format!(
            "docker {} did not finish within {} minutes",
            args[..2].join(" "),
            BUILD_CACHE_LIMIT.as_secs() / 60
        )),
        Ok(ran) if ran.code == Some(0) => Ok(ran.stdout),
        Ok(ran) => Err(cache_refusal(&ran.stderr)),
        Err(crate::util::Fail(why)) => Err(why),
    }
}

/// Whether a record is one a prune without --all may take: no build holds it (reclaimable), no image shares it, and it
/// is not a frontend's or internal. Pure.
fn prunable(record: &HashMap<&str, &str>) -> bool {
    record.get("Reclaimable") == Some(&"true")
        && record.get("Shared") != Some(&"true")
        && !matches!(record.get("Type").copied(), Some("frontend" | "internal"))
}

/// Whether the week's prune takes a prunable record: last used at least `hours` ago, or never. Pure.
fn unused_for(record: &HashMap<&str, &str>, hours: u64) -> bool {
    record
        .get("Last used")
        .is_none_or(|said| last_used_hours(said).is_some_and(|ago| ago >= hours))
}

/// A record's type as BuildKit filters it: one du prints none for (older buildx) is `regular`, as BuildKit reads an empty
/// one. Pure.
fn record_type<'a>(record: &HashMap<&str, &'a str>) -> &'a str {
    match record.get("Type").copied() {
        None | Some("") => "regular",
        Some(kind) => kind,
    }
}

/// Whether the age rule takes a prunable record: a cache mount unused `mount_hours`, anything else `hours`. Pure.
fn aged_out(record: &HashMap<&str, &str>, hours: u64, mount_hours: u64) -> bool {
    let bound = if record_type(record) == CACHE_MOUNT {
        mount_hours
    } else {
        hours
    };
    unused_for(record, bound)
}

/// A record's size as du says it. Pure.
fn record_bytes(record: &HashMap<&str, &str>) -> u64 {
    record
        .get("Size")
        .and_then(|size| crate::uninstall::parse_docker_size(size.trim_end_matches('*')))
        .unwrap_or(0)
}

/// The bytes the age rule's prunes (`docker builder prune --filter until=<hours>h --filter type=<type>`) would take,
/// read off `docker buildx du --verbose`: each record no build holds (reclaimable), shared with no image, of a kind a
/// prune without --all touches (not a frontend or internal record), and last used at least `hours` ago, `mount_hours` for
/// a cache mount, or never (BuildKit prunes those too). A record whose "last used" reads as nothing docker says counts as
/// recent: the estimate errs low. Pure.
fn stale_cache_bytes(verbose: &str, hours: u64, mount_hours: u64) -> u64 {
    cache_records(verbose)
        .iter()
        .filter(|record| prunable(record) && aged_out(record, hours, mount_hours))
        .map(record_bytes)
        .sum()
}

/// The bytes the cap's two prunes (`--max-used-space <cap>`, first filtered to `type=regular`, then not) would take after
/// the age rule, by BuildKit's rule (cache/manager.go `prune`): every record no image shares counts toward the cap, held
/// or not, whatever the filter, and the prunable ones the filter matches go one at a time, the least recently used first,
/// until the count is under it. So layers go first and the rest, cache mounts among them, only past what layers free. A
/// record whose "last used" reads as nothing docker says goes last. Pure.
fn over_cap_bytes(verbose: &str, hours: u64, mount_hours: u64, cap: u64) -> u64 {
    let records = cache_records(verbose);
    let left: Vec<&HashMap<&str, &str>> = records
        .iter()
        .filter(|record| {
            record.get("Shared") != Some(&"true")
                && !(prunable(record) && aged_out(record, hours, mount_hours))
        })
        .collect();
    let mut counted: u64 = left.iter().map(|record| record_bytes(record)).sum();
    let oldest_first = |layers: bool| {
        let mut found: Vec<(u64, u64)> = left
            .iter()
            .filter(|record| prunable(record) && (record_type(record) == "regular") == layers)
            .map(|record| {
                let ago = record
                    .get("Last used")
                    .and_then(|said| last_used_hours(said))
                    .unwrap_or(0);
                (ago, record_bytes(record))
            })
            .collect();
        found.sort_by_key(|&(ago, _)| std::cmp::Reverse(ago));
        found
    };
    // The second prune is unfiltered, so it would take a layer the first left too; the first left none while the count
    // was over the cap, and the second starts only then.
    let mut taken = 0;
    for (_, bytes) in oldest_first(true).into_iter().chain(oldest_first(false)) {
        if counted < cap {
            break;
        }
        counted -= bytes;
        taken += bytes;
    }
    taken
}

/// Every record `docker buildx du --verbose` lists, field by field. The totals du ends with fold into the last record
/// without overriding it, and none of them reads `true`, so they make no record prunable or shared. Pure.
fn cache_records(verbose: &str) -> Vec<HashMap<&str, &str>> {
    let mut records: Vec<HashMap<&str, &str>> = Vec::new();
    for line in verbose.lines() {
        // A field starts its line; an indented one is a record's parent, or a description's later lines.
        if line.starts_with(char::is_whitespace) {
            continue;
        }
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        let key = key.trim();
        if key == "ID" {
            records.push(HashMap::new());
        }
        // The first of each field wins: the totals du ends with fold into the last record without overriding it.
        if let Some(record) = records.last_mut() {
            record.entry(key).or_insert(value.trim());
        }
    }
    records
}

/// The fewest hours a "last used" docker says (`3 weeks ago`, `About an hour ago`) can mean. Docker's humane durations
/// (go-units) are hours below two days, days below two weeks, weeks below two months, then months of 30 days, then
/// years. None for words it never says. Pure.
fn last_used_hours(said: &str) -> Option<u64> {
    let lower = said.trim().to_ascii_lowercase();
    let said = lower.strip_suffix(" ago").unwrap_or(&lower);
    match said {
        "less than a second" | "about a minute" => return Some(0),
        "about an hour" => return Some(1),
        _ => {}
    }
    let (count, unit) = said.split_once(' ')?;
    let count: u64 = count.parse().ok()?;
    let hours_each = match unit.strip_suffix('s').unwrap_or(unit) {
        "second" | "minute" => 0,
        "hour" => 1,
        "day" => 24,
        "week" => 7 * 24,
        "month" => 30 * 24,
        "year" => 365 * 24,
        _ => return None,
    };
    Some(count.saturating_mul(hours_each))
}

/// Why docker would not read or prune the build cache, in a few words: its first line, or that buildx is missing. Pure.
fn cache_refusal(stderr: &str) -> String {
    match stderr.lines().map(str::trim).find(|line| !line.is_empty()) {
        None => "docker gave no reason".to_string(),
        Some(line)
            if line.contains("unknown command") || line.contains("is not a docker command") =>
        {
            "docker buildx is not installed".to_string()
        }
        Some(line) => line.chars().take(200).collect(),
    }
}

/// The report's row for the releases updates left behind, or None when there was nothing to take. Pure.
fn superseded_row(swept: &Swept, verb: &str) -> Option<(ui::Tone, String)> {
    match swept {
        Swept::Removed(images) if images.is_empty() => None,
        Swept::Removed(images) => Some((
            ui::Tone::Ok,
            format!(
                "{verb} {} updates left behind, unused for a day",
                crate::util::plural(images.len(), "image")
            ),
        )),
        Swept::Skipped(why) => Some((ui::Tone::Skip, format!("not looked at: {why}"))),
    }
}

/// The report's build cache row, or None when there was nothing to take. Pure.
fn build_cache_row(cache: &BuildCache, dry_run: bool) -> Option<(ui::Tone, String)> {
    match cache {
        BuildCache::Reclaimed(0) => None,
        BuildCache::Reclaimed(bytes) => Some((
            ui::Tone::Ok,
            format!(
                "{} {} no build has used in {} days ({} for cache mounts), or past {} least recently used first",
                if dry_run {
                    "would remove about"
                } else {
                    "removed"
                },
                crate::util::human_bytes(*bytes),
                BUILD_CACHE_UNUSED_HOURS / 24,
                BUILD_CACHE_MOUNT_UNUSED_HOURS / 24,
                crate::util::human_bytes(BUILD_CACHE_MAX_BYTES)
            ),
        )),
        BuildCache::Skipped(why) => Some((
            ui::Tone::Skip,
            format!(
                "{}: {why}",
                if dry_run {
                    "not measured"
                } else {
                    "not pruned"
                }
            ),
        )),
    }
}

/// Decides, and in a real run carries out, the fate of every sandbox's backups this side holds; every decision is logged.
/// A real run decides under the sandbox's lock, so that what it saw is what it acts on.
fn backups(tally: &mut Tally, known: &Known, dry_run: bool) {
    let held = backup::held_here();
    if held.is_empty() {
        return;
    }
    let log = Log::create("tidy").ok();
    let note = |line: &str| {
        if let Some(log) = &log {
            log.line(line);
        }
    };
    for slug in held {
        if dry_run {
            // A real run has moved what this sandbox left behind into the trash by now, from where it may come back.
            if tally.trashed_sets.contains(&slug) {
                note(&format!(
                    "backups of {slug}: keep — its volumes would be in the trash"
                ));
                continue;
            }
            match decided(&slug, known).1 {
                BackupFate::Keep(why) => note(&format!("backups of {slug}: keep — {why}")),
                BackupFate::Remove(why) => {
                    note(&format!("backups of {slug}: would remove — {why}"));
                    tally.backups.push((slug, why, 0));
                }
            }
            continue;
        }
        let Some(_held) = locked(tally, &slug) else {
            note(&format!(
                "backups of {slug}: left for the next tidy, their lock could not be taken"
            ));
            continue;
        };
        let (standing, fate) = decided(&slug, known);
        match fate {
            BackupFate::Keep(why) => {
                note(&format!("backups of {slug}: keep — {why}"));
                // One kept is one backup (backup.rs `forget_script`): a repository of older ones is trimmed to its newest.
                if let Some(freed) = backup::trim_to_one(&slug) {
                    note(&format!(
                        "backups of {slug}: trimmed to the newest, {:.1} GB given back",
                        freed as f64 / 1e9
                    ));
                    tally.trimmed.push((slug, freed));
                }
            }
            BackupFate::Remove(why) => {
                note(&format!("backups of {slug}: remove — {why}"));
                match backup::discard(&slug) {
                    Ok(bytes) => {
                        // The last copy of a sandbox gone for good takes its at-rest key with it (at_rest.rs). A live one keeps it.
                        if standing == Standing::Gone {
                            crate::sandbox::at_rest::forget(&crate::sandbox::at_rest::sandbox_key(
                                &slug,
                            ));
                        }
                        tally.backups.push((slug, why, bytes));
                    }
                    Err(failed) => note(&format!("backups of {slug}: could not remove — {failed}")),
                }
            }
        }
    }
}

fn decided(slug: &str, known: &Known) -> (Standing, BackupFate) {
    let standing = standing_of(slug, known);
    let keepers_last = match &standing {
        Standing::Theirs(_) => backup::last_said(slug),
        _ => None,
    };
    let fate = backup_fate(
        &standing,
        backup::last_here(slug),
        keepers_last,
        modified_ms(&archived(slug)),
        now_ms(),
    );
    (standing, fate)
}

/// Where the sandbox stands now. A container docker did not answer about may be the live sandbox: whose the backup is
/// stays unknown, and kept.
fn standing_of(slug: &str, known: &Known) -> Standing {
    let seen = [
        docker::container_presence(&container_of(slug)),
        docker::container_presence(&parked_of(slug)),
    ];
    if seen.iter().any(docker::Presence::exists) {
        return match side::keeper(slug) {
            Keeper::Here => Standing::Ours,
            Keeper::Unknown => Standing::Unknown,
            // A keeper fallen silent is adopted here, and this side's backup may be the freshest there is.
            Keeper::Elsewhere(keeper) => match side::lease(slug, &keeper) {
                Some(_) => Standing::Ours,
                None => Standing::Theirs(keeper),
            },
        };
    }
    if seen.iter().any(|one| one.unknown().is_some()) {
        return Standing::Unknown;
    }
    match trashed_now(&known.live) {
        None => Standing::Unknown,
        Some(trashed) if trashed.iter().any(|one| one == slug) => Standing::Trashed,
        Some(_) if known.has(slug) || record::record_path(slug).exists() => Standing::Unknown,
        Some(_) => Standing::Gone,
    }
}

/// The `--json` answer. Pure over what was found.
fn report(tally: &Tally, dry_run: bool, purged: &[String]) -> Value {
    let mut said = json!({
        "dryRun": dry_run,
        "images": tally.images,
        "skippedBusy": tally.busy,
        "adopted": tally.adopted.iter().map(|(slug, adoption)| {
            let mut entry = adoption.json();
            entry["slug"] = json!(slug);
            entry
        }).collect::<Vec<Value>>(),
        "danglingBuilds": tally.dangling,
        "supersededImages": match &tally.superseded {
            Swept::Removed(images) => json!(images),
            Swept::Skipped(_) => json!([]),
        },
        // In a dry run, `bytes` is what the prune would take.
        "buildCache": match &tally.build_cache {
            BuildCache::Reclaimed(bytes) => json!({ "bytes": bytes, "unusedForHours": BUILD_CACHE_UNUSED_HOURS, "cacheMountUnusedForHours": BUILD_CACHE_MOUNT_UNUSED_HOURS, "keptBytes": BUILD_CACHE_MAX_BYTES }),
            BuildCache::Skipped(why) => json!({ "bytes": 0, "unusedForHours": BUILD_CACHE_UNUSED_HOURS, "cacheMountUnusedForHours": BUILD_CACHE_MOUNT_UNUSED_HOURS, "keptBytes": BUILD_CACHE_MAX_BYTES, "skipped": why }),
        },
        "spentFileBytes": tally.spent_files,
        "records": tally.records,
        "recordsPruned": tally.records_pruned,
        "purgedFromTrash": purged,
        "orphanVolumes": tally.orphan_volumes,
        "orphanNetworks": tally.orphan_networks,
        "trashedVolumeSets": tally.trashed_sets,
        "otherSidesVolumes": tally.other_sides.iter().map(|(slug, side)| json!({ "slug": slug, "side": side.wire() })).collect::<Vec<Value>>(),
        "backups": tally.backups.iter().map(|(slug, why, bytes)| json!({ "slug": slug, "reason": why, "bytes": bytes })).collect::<Vec<Value>>(),
        "trimmedBackups": tally.trimmed.iter().map(|(slug, bytes)| json!({ "slug": slug, "bytes": bytes })).collect::<Vec<Value>>(),
    });
    if !tally.untold.is_empty() {
        said["skippedUnknown"] = tally
            .untold
            .iter()
            .map(|(slug, why)| json!({ "slug": slug, "reason": why }))
            .collect();
    }
    said
}

/// The stop for a listing Docker would not give: never read as an empty device.
fn nothing_listed(what: &str) -> String {
    ui::explain(
        "Nothing was removed.",
        Some(&format!("Docker could not list the {what} on this device.")),
        Some("ic docker prepare --dry-run"),
    )
}

/// What a person reads: one report, a row per kind of thing tidied, the leftovers it would not touch named under it.
fn say(tally: &Tally, dry_run: bool, purged: &[String], unattended: bool) {
    use crate::util::plural;
    let verb = if dry_run { "would remove" } else { "removed" };
    let moved = if dry_run { "would move" } else { "moved" };
    ui::report(
        "intentic · tidy",
        Some(if dry_run {
            "a dry run: nothing is removed"
        } else {
            "this device's sandboxes"
        }),
    );
    let mut rows = vec![ui::Item::new(
        if tally.images.is_empty() {
            ui::Tone::Skip
        } else {
            ui::Tone::Ok
        },
        "images",
        format!(
            "{verb} {} no sandbox here can use",
            plural(tally.images.len(), "image")
        ),
    )];
    if tally.dangling > 0 {
        rows.push(ui::Item::new(
            ui::Tone::Ok,
            "environment builds",
            format!("{verb} {} a rebuild left behind", tally.dangling),
        ));
    }
    if let Some((tone, meta)) = superseded_row(&tally.superseded, verb) {
        rows.push(ui::Item::new(tone, "earlier releases", meta));
    }
    if let Some((tone, meta)) = build_cache_row(&tally.build_cache, dry_run) {
        rows.push(ui::Item::new(tone, "build cache", meta));
    }
    if tally.spent_files > 0 {
        rows.push(ui::Item::new(
            ui::Tone::Ok,
            "files",
            format!(
                "{verb} {} of downloads and working files nothing reads any more",
                crate::util::human_bytes(tally.spent_files)
            ),
        ));
    }
    if !tally.records.is_empty() {
        rows.push(ui::Item::new(
            ui::Tone::Ok,
            "records",
            format!(
                "{moved} {} of sandboxes that are gone or kept by another side to {}",
                tally.records.len(),
                archive_dir().display()
            ),
        ));
    }
    if tally.records_pruned > 0 {
        rows.push(ui::Item::new(
            ui::Tone::Ok,
            "archived records",
            format!("{verb} {} older than 90 days", tally.records_pruned),
        ));
    }
    if !purged.is_empty() {
        rows.push(ui::Item::new(
            ui::Tone::Ok,
            "removed sandboxes",
            format!(
                "{} {} whose recovery window ran out: {}",
                if dry_run { "would delete" } else { "deleted" },
                plural(purged.len(), "sandbox"),
                purged.join(", ")
            ),
        ));
    }
    if !tally.trashed_sets.is_empty() {
        rows.push(ui::Item::new(
            ui::Tone::Ok,
            "unclaimed volumes",
            format!(
                "{moved} those of {} into the trash for {} days",
                tally.trashed_sets.join(", "),
                trash::GRACE_DAYS
            ),
        ));
    }
    for (slug, freed) in &tally.trimmed {
        rows.push(ui::Item::new(
            ui::Tone::Ok,
            format!("backups of {slug}"),
            format!(
                "trimmed to the newest, {:.1} GB given back",
                *freed as f64 / 1e9
            ),
        ));
    }
    for (slug, why, bytes) in &tally.backups {
        rows.push(ui::Item::new(
            ui::Tone::Ok,
            format!("backups of {slug}"),
            format!(
                "{verb}{}: {why}",
                if *bytes > 0 {
                    format!(" {:.1} GB", *bytes as f64 / 1e9)
                } else {
                    String::new()
                }
            ),
        ));
    }
    if !tally.busy.is_empty() {
        rows.push(ui::Item::new(
            ui::Tone::Skip,
            "busy",
            format!(
                "left for the next tidy, another ic run holds {}",
                tally.busy.join(", ")
            ),
        ));
    }
    for (slug, why) in &tally.untold {
        rows.push(ui::Item::new(
            ui::Tone::Skip,
            slug.clone(),
            format!("left for the next tidy: {why}"),
        ));
    }
    for (slug, adoption) in &tally.adopted {
        rows.push(ui::Item::new(
            ui::Tone::Skip,
            slug.clone(),
            adoption.sentence(),
        ));
    }
    ui::items(&rows);
    for image in &tally.images {
        ui::plain(&format!("          {image}"));
    }

    let named: Vec<&String> = tally
        .orphan_volumes
        .iter()
        .chain(tally.orphan_networks.iter())
        .filter(|name| {
            volume_slug(name)
                .or_else(|| name.strip_prefix(NETWORK_PREFIX))
                .is_none_or(|slug| !tally.trashed_sets.iter().any(|set| set == slug))
        })
        .collect();
    if named.is_empty() {
        return;
    }
    ui::section("left alone, no sandbox here claims them");
    let mut left: Vec<ui::Item> = named
        .iter()
        .map(|name| ui::Item::new(ui::Tone::Skip, name.to_string(), String::new()))
        .collect();
    for (slug, side) in &tally.other_sides {
        left.push(ui::Item::new(
            ui::Tone::Skip,
            format!("{slug}'s"),
            format!("made by ic on {}, whose own tidy decides", side.name()),
        ));
    }
    ui::items(&left);
    if !unattended {
        ui::note("If you might need them they are safe where they are: the machine agent's daily tidy moves unclaimed ones into the trash.");
        ui::later(&[(
            "remove one now".to_string(),
            "docker volume rm <name>".to_string(),
        )]);
    }
}

#[cfg(test)]
mod run_tests;
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_image_is_ours_only_by_the_families_ic_writes() {
        assert_eq!(
            owner_of("intentic-sandbox-rollback-sandbox-abc:0123456789ab"),
            Some(("sandbox-abc".to_string(), true))
        );
        assert_eq!(
            owner_of("intentic-sandbox-env-sandbox-abc:91a8ec75fa46"),
            Some(("sandbox-abc".to_string(), false))
        );
        // The environment build pinned beside a base is a rollback pin too, and only in that family.
        assert_eq!(
            owner_of("intentic-sandbox-rollback-sandbox-abc:env-91a8ec75fa46"),
            Some(("sandbox-abc".to_string(), true))
        );
        assert_eq!(
            owner_of("intentic-sandbox-env-sandbox-abc:env-91a8ec75fa46"),
            None
        );
        assert_eq!(
            owner_of("intentic-sandbox-rollback-sandbox-abc:env-latest"),
            None
        );
        assert_eq!(
            owner_of("intentic-sandbox-dev-env-sandbox-abc:2238823e9835"),
            Some(("sandbox-abc".to_string(), false))
        );
        // A tag a person made by hand under one of those names is theirs, whatever it is called.
        assert_eq!(
            owner_of("intentic-sandbox-dev-env-sandbox-abc:prefix-rollback-20260922"),
            None
        );
        // The base images, a runner's build under another name, and anything else on the machine are not.
        assert_eq!(owner_of("ghcr.io/intentic/sandbox:stable"), None);
        assert_eq!(owner_of("intentic-sandbox:dev"), None);
        assert_eq!(owner_of("postgres:18"), None);
    }

    #[test]
    fn the_environment_build_a_record_pins_is_kept_with_its_base() {
        let record = ChannelRecord {
            kept: vec![Pin {
                image: "intentic-sandbox-rollback-x:111111111111".to_string(),
                env_image: Some("intentic-sandbox-rollback-x:env-aaaaaaaaaaaa".to_string()),
                env_hash: Some("feed".to_string()),
                ..Pin::default()
            }],
            ..ChannelRecord::default()
        };
        let named: Vec<String> = record.targets().iter().flat_map(Pin::images).collect();
        assert!(in_use(
            "intentic-sandbox-rollback-x:env-aaaaaaaaaaaa",
            "sha256:old-env",
            &[],
            &named
        ));
        assert!(in_use(
            "intentic-sandbox-rollback-x:111111111111",
            "sha256:old-base",
            &[],
            &named
        ));
    }

    #[test]
    fn an_image_in_use_is_one_a_container_runs_or_a_record_names() {
        let used = vec!["sha256:run".to_string()];
        let named = vec!["intentic-sandbox-rollback-x:pin".to_string()];
        assert!(in_use(
            "intentic-sandbox-env-x:a",
            "sha256:run",
            &used,
            &named
        ));
        assert!(in_use(
            "intentic-sandbox-rollback-x:pin",
            "sha256:other",
            &used,
            &named
        ));
        assert!(!in_use(
            "intentic-sandbox-env-x:old",
            "sha256:old",
            &used,
            &named
        ));
    }

    #[test]
    fn all_four_volume_families_and_the_network_are_grouped_by_their_sandbox() {
        let volumes: Vec<(String, String)> = [
            ("intentic-workspace-gone", ""),
            ("intentic-history-gone", ""),
            ("intentic-docker-gone", ""),
            ("intentic-dind-docker-gone", ""),
            ("intentic-workspace-live", ""),
            ("intentic-history-runner-ci", ""),
            ("intentic-workspace-theirs", "linux/ubuntu"),
            ("intentic-trashed-1-old", ""),
            ("intentic-dev-agent-auth", ""),
            ("postgres-data", ""),
        ]
        .iter()
        .map(|(name, label)| (name.to_string(), label.to_string()))
        .collect();
        let networks = vec![
            "bridge".to_string(),
            "intentic-workspace-gone".to_string(),
            "intentic-workspace-netonly".to_string(),
            "intentic-workspace-live".to_string(),
        ];
        let known = |slug: &str| slug == "live";
        let sets = orphans(&volumes, &networks, &known);
        let slugs: Vec<&str> = sets.iter().map(|set| set.slug.as_str()).collect();
        assert_eq!(slugs, vec!["gone", "netonly", "theirs"]);
        assert_eq!(sets[0].volumes.len(), 4, "every family, the dind one too");
        assert_eq!(sets[0].network.as_deref(), Some("intentic-workspace-gone"));
        assert!(sets[1].volumes.is_empty());
        assert_eq!(sets[2].side, Side::parse("linux/ubuntu"));

        let here = Side::new("linux", Some("archlinux"));
        assert_eq!(orphan_fate(&sets[0], false, &here), OrphanFate::Trash);
        assert_eq!(
            orphan_fate(&sets[0], true, &here),
            OrphanFate::Recorded,
            "a record here still claims it"
        );
        assert_eq!(orphan_fate(&sets[1], false, &here), OrphanFate::NetworkOnly);
        assert_eq!(
            orphan_fate(&sets[2], false, &here),
            OrphanFate::OtherSide(Side::new("linux", Some("ubuntu")))
        );
        assert_eq!(
            orphan_fate(&sets[2], false, &Side::new("linux", None)),
            OrphanFate::Trash,
            "a side with no environment cannot tell, and the label's platform is its own"
        );
    }

    #[test]
    fn a_runners_volumes_are_never_tidys() {
        assert_eq!(volume_slug("intentic-workspace-runner-omen"), None);
        assert_eq!(volume_slug("intentic-docker-sandbox-1"), Some("sandbox-1"));
        assert_eq!(volume_slug("intentic-workspace-"), None);
    }

    #[test]
    fn a_record_holding_only_a_report_key_is_told_from_one_that_names_images() {
        let only_key = ChannelRecord {
            report_key: Some("k".to_string()),
            report_platform: Some("https://api.intentic.dev".to_string()),
            written: Some(5),
            side: Some("windows".to_string()),
            ..ChannelRecord::default()
        };
        assert!(report_only(&only_key));
        assert!(!report_only(&ChannelRecord {
            current: Some("ghcr.io/intentic/sandbox:stable".to_string()),
            ..only_key.clone()
        }));
        assert!(!report_only(&ChannelRecord {
            previous: Some("pin".to_string()),
            ..only_key
        }));
    }

    /// `docker buildx du --verbose` as buildx 0.39 prints it (spaces after each key), with one record in the tab layout
    /// older buildx prints, and the totals du ends with.
    const DU_VERBOSE: &str = "ID:           old-private
Parents:
 - k6lveuyv5sb6rr2fq6s91drfs
Created at:   2026-10-19 23:47:47.383168274 +0000 UTC
Mutable:      false
Reclaimable:  true
Shared:       false
Size:         1.454GB
Description:  [build 3/6] RUN cargo build --release
Usage count:  1
Last used:    3 weeks ago
Type:         regular

ID:           old-shared-with-an-image
Created at:   2026-10-17 17:51:27.759319113 +0000 UTC
Mutable:      false
Reclaimable:  true
Shared:       true
Size:         8.818GB
Description:  pulled from docker.io/library/nginx:1.30.5-alpine3.24
Usage count:  1
Last used:    3 weeks ago
Type:         regular

ID:           recent
Reclaimable:  true
Shared:       false
Size:         2GB
Last used:    15 hours ago
Type:         regular

ID:           six-days
Reclaimable:  true
Shared:       false
Size:         3GB
Last used:    6 days ago
Type:         regular

ID:           seven-days
Reclaimable:  true
Shared:       false
Size:         1GB
Last used:    7 days ago
Type:         regular

ID:           old-frontend
Reclaimable:  true
Shared:       false
Size:         40MB
Last used:    2 months ago
Type:         frontend

ID:           in-use
Reclaimable:  false
Shared:       false
Size:         5GB
Last used:    3 weeks ago
Type:         regular

ID:           never-used
Reclaimable:  true
Shared:       false
Size:         2MB
Type:         exec.cachemount

ID:           mount-two-weeks
Reclaimable:  true
Shared:       false
Size:         8GB
Description:  cached mount /var/cache/toolchain from exec /bin/sh -c sdkmanager --install
Last used:    2 weeks ago
Type:         exec.cachemount

ID:           mount-two-months
Reclaimable:  true
Shared:       false
Size:         600MB
Last used:    2 months ago
Type:         exec.cachemount

ID:           unreadable-age
Reclaimable:  true
Shared:       false
Size:         7GB
Last used:    a while ago
Type:         regular

ID:\t\told-tab-layout
Parent:\t\tabc
Reclaimable:\ttrue
Size:\t\t500MB
Description:\tmount / from exec /bin/sh -c apt-get install -y clang
Last used:\t2 weeks ago

Shared:\t\t4.21GB
Private:\t10.69GB
Reclaimable:\t14.9GB
Total:\t\t14.9GB";

    #[test]
    fn a_dry_run_counts_the_build_cache_the_prune_would_take() {
        let (week, month) = (BUILD_CACHE_UNUSED_HOURS, BUILD_CACHE_MOUNT_UNUSED_HOURS);
        // Private, unheld, not a frontend's, unused a week or more (or never used): old-private, seven-days, never-used,
        // the old layout's record (no type: a layer) and the cache mount unused two months. Shared, recent, six days, a
        // frontend, in use, of an unreadable age, or a cache mount unused only two weeks: not.
        assert_eq!(
            stale_cache_bytes(DU_VERBOSE, week, month),
            1_454_000_000 + 1_000_000_000 + 2_000_000 + 500_000_000 + 600_000_000
        );
        assert_eq!(
            stale_cache_bytes(DU_VERBOSE, 24, month),
            1_454_000_000 + 3_000_000_000 + 1_000_000_000 + 2_000_000 + 500_000_000 + 600_000_000,
            "a shorter bound takes six days too, never the record used 15 hours ago"
        );
        assert_eq!(
            stale_cache_bytes(DU_VERBOSE, week, week),
            1_454_000_000 + 1_000_000_000 + 2_000_000 + 500_000_000 + 8_000_000_000 + 600_000_000,
            "the cache mount unused two weeks goes only under a week's bound"
        );
        // An empty cache prints only the totals, or nothing.
        assert_eq!(
            stale_cache_bytes(
                "Shared:\t\t0B\nPrivate:\t0B\nReclaimable:\t0B\nTotal:\t\t0B",
                week,
                month
            ),
            0
        );
        assert_eq!(stale_cache_bytes("", week, month), 0);
    }

    #[test]
    fn the_age_rule_prunes_each_record_type_on_its_own_bound() {
        assert_eq!(
            age_rules(),
            vec![
                ("regular", 168),
                ("source.local", 168),
                ("source.git.checkout", 168),
                ("exec.cachemount", 720)
            ]
        );
    }

    #[test]
    fn the_cap_takes_layers_least_recently_used_first_and_cache_mounts_only_past_them() {
        let (week, month) = (BUILD_CACHE_UNUSED_HOURS, BUILD_CACHE_MOUNT_UNUSED_HOURS);
        // Left by the age rule and shared with no image: recent (2GB layer, 15 hours), six-days (3GB layer),
        // old-frontend (40MB), in-use (5GB, held), mount-two-weeks (8GB cache mount) and unreadable-age (7GB layer),
        // 25.04GB counted toward the cap. Layers go first, oldest use first: six-days, recent, then the unreadable age;
        // the cache mount only once no prunable layer is left; the held one and the frontend's never.
        assert_eq!(
            over_cap_bytes(DU_VERBOSE, week, month, 100_000_000_000),
            0,
            "under the cap nothing goes"
        );
        assert_eq!(
            over_cap_bytes(DU_VERBOSE, week, month, 23_000_000_000),
            3_000_000_000,
            "six days alone brings 25.04GB under 23GB"
        );
        assert_eq!(
            over_cap_bytes(DU_VERBOSE, week, month, 21_000_000_000),
            3_000_000_000 + 2_000_000_000,
            "then the layer used 15 hours ago, before the cache mount unused two weeks"
        );
        assert_eq!(
            over_cap_bytes(DU_VERBOSE, week, month, 14_000_000_000),
            3_000_000_000 + 2_000_000_000 + 7_000_000_000,
            "every layer before the cache mount"
        );
        assert_eq!(
            over_cap_bytes(DU_VERBOSE, week, month, 1),
            3_000_000_000 + 2_000_000_000 + 7_000_000_000 + 8_000_000_000,
            "never what a build holds or a frontend's"
        );
        assert_eq!(over_cap_bytes("", week, month, 1), 0);
    }

    #[test]
    fn a_last_used_is_read_as_the_fewest_hours_it_can_mean() {
        for (said, hours) in [
            ("Less than a second ago", Some(0)),
            ("About a minute ago", Some(0)),
            ("12 minutes ago", Some(0)),
            ("About an hour ago", Some(1)),
            ("47 hours ago", Some(47)),
            ("6 days ago", Some(144)),
            ("7 days ago", Some(168)),
            ("3 weeks ago", Some(504)),
            ("2 months ago", Some(1440)),
            ("2 years ago", Some(17_520)),
            ("a while ago", None),
            ("", None),
        ] {
            assert_eq!(last_used_hours(said), hours, "{said}");
        }
    }

    #[test]
    fn a_docker_that_cannot_reach_its_build_cache_is_named_in_a_few_words() {
        assert_eq!(
            cache_refusal(
                "docker: unknown command: docker buildx\n\nRun 'docker --help' for more information"
            ),
            "docker buildx is not installed"
        );
        assert_eq!(
            cache_refusal("docker: 'buildx' is not a docker command.\nSee 'docker --help'"),
            "docker buildx is not installed"
        );
        assert_eq!(
            cache_refusal("\nERROR: no builder \"ci\" found\n"),
            "ERROR: no builder \"ci\" found"
        );
        assert_eq!(cache_refusal(""), "docker gave no reason");
    }

    #[test]
    fn the_build_cache_row_says_what_went_or_why_nothing_did() {
        assert_eq!(build_cache_row(&BuildCache::Reclaimed(0), false), None);
        assert_eq!(build_cache_row(&BuildCache::Reclaimed(0), true), None);
        assert_eq!(
            build_cache_row(&BuildCache::Reclaimed(29_280_000_000), false),
            Some((
                ui::Tone::Ok,
                "removed 29.3 GB no build has used in 7 days (30 for cache mounts), or past 40.0 GB least recently used first".to_string()
            ))
        );
        assert_eq!(
            build_cache_row(&BuildCache::Reclaimed(29_280_000_000), true),
            Some((
                ui::Tone::Ok,
                "would remove about 29.3 GB no build has used in 7 days (30 for cache mounts), or past 40.0 GB least recently used first"
                    .to_string()
            ))
        );
        let missing = BuildCache::Skipped("docker buildx is not installed".to_string());
        assert_eq!(
            build_cache_row(&missing, true),
            Some((
                ui::Tone::Skip,
                "not measured: docker buildx is not installed".to_string()
            ))
        );
        assert_eq!(
            build_cache_row(&missing, false),
            Some((
                ui::Tone::Skip,
                "not pruned: docker buildx is not installed".to_string()
            ))
        );
        // What a prune that took nothing prints reads as nothing taken, so the row stays out.
        assert_eq!(crate::engine::prune_reclaimed("Total:\t0B"), Some(0));
    }

    #[test]
    fn the_json_answer_carries_the_build_cache_and_why_it_was_skipped() {
        let mut tally = Tally {
            build_cache: BuildCache::Reclaimed(1_500_000_000),
            ..Tally::default()
        };
        let answer = report(&tally, false, &[]);
        assert_eq!(
            answer["buildCache"],
            json!({ "bytes": 1_500_000_000u64, "unusedForHours": 168, "cacheMountUnusedForHours": 720, "keptBytes": 40_000_000_000u64 })
        );
        tally.build_cache = BuildCache::Skipped("docker gave no reason".to_string());
        let answer = report(&tally, true, &[]);
        assert_eq!(answer["buildCache"]["bytes"], json!(0));
        assert_eq!(
            answer["buildCache"]["skipped"],
            json!("docker gave no reason")
        );
    }

    #[test]
    fn the_archive_keeps_a_record_ninety_days() {
        assert!(!archive_expired(0, 89 * DAY_MS));
        assert!(archive_expired(0, 90 * DAY_MS));
    }

    #[test]
    fn a_backup_goes_only_when_it_is_a_stale_duplicate_or_its_sandbox_is_long_gone() {
        let now = 1_791_240_330_000;
        let wsl = Side::new("linux", Some("archlinux"));
        // rog: a Windows-side backup of a WSL-kept sandbox, made before the side split; WSL has backed it up since.
        assert!(matches!(
            backup_fate(
                &Standing::Theirs(wsl.clone()),
                Some(now - 40 * DAY_MS),
                Some((wsl.clone(), now - DAY_MS)),
                None,
                now
            ),
            BackupFate::Remove(_)
        ));
        // The keeper has not backed it up since: this side's may be the only copy.
        assert!(matches!(
            backup_fate(
                &Standing::Theirs(wsl.clone()),
                Some(now - DAY_MS),
                Some((wsl.clone(), now - 2 * DAY_MS)),
                None,
                now
            ),
            BackupFate::Keep(_)
        ));
        assert!(matches!(
            backup_fate(
                &Standing::Theirs(wsl.clone()),
                Some(now - DAY_MS),
                None,
                None,
                now
            ),
            BackupFate::Keep(_)
        ));
        // Within the margin of two clocks: kept.
        assert!(matches!(
            backup_fate(
                &Standing::Theirs(wsl.clone()),
                Some(now - DAY_MS),
                Some((wsl.clone(), now - DAY_MS + 60_000)),
                None,
                now
            ),
            BackupFate::Keep(_)
        ));
        // Another side's backup.json, not the keeper's: proves nothing about the keeper's copy.
        assert!(matches!(
            backup_fate(
                &Standing::Theirs(wsl.clone()),
                Some(now - 40 * DAY_MS),
                Some((Side::new("windows", Some("windows")), now)),
                None,
                now
            ),
            BackupFate::Keep(_)
        ));
        // Ours, unknown, trashed: always kept.
        for standing in [Standing::Ours, Standing::Unknown, Standing::Trashed] {
            assert!(matches!(
                backup_fate(&standing, Some(0), None, Some(0), now),
                BackupFate::Keep(_)
            ));
        }
        // Gone: thirty days from the later of its archiving and the last backup.
        assert!(matches!(
            backup_fate(
                &Standing::Gone,
                Some(now - 31 * DAY_MS),
                None,
                Some(now - 40 * DAY_MS),
                now
            ),
            BackupFate::Remove(_)
        ));
        assert!(matches!(
            backup_fate(
                &Standing::Gone,
                Some(now - 40 * DAY_MS),
                None,
                Some(now - 10 * DAY_MS),
                now
            ),
            BackupFate::Keep(_)
        ));
        assert!(matches!(
            backup_fate(
                &Standing::Gone,
                Some(now - 5 * DAY_MS),
                None,
                Some(now - 40 * DAY_MS),
                now
            ),
            BackupFate::Keep(_)
        ));
        assert!(matches!(
            backup_fate(&Standing::Gone, None, None, None, now),
            BackupFate::Keep(_)
        ));
    }
}
