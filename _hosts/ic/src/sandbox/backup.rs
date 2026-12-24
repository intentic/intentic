use std::path::PathBuf;
use std::time::Duration;

use serde_json::{json, Value};

use crate::checks;
use crate::docker;
use crate::logfile::{intentic_home, Log};
use crate::record::{self, Phase};
use crate::sandbox::at_rest;
use crate::sandbox::backup_repo::{self, Location};
use crate::sandbox::backup_room;
use crate::sandbox::backup_seal::{self, KeyPlan, TargetKey};
use crate::sandbox::backup_target::{self, Identity, Opened, NO_REPOSITORY};
use crate::sandbox::inside::{self, Read};
use crate::sandbox::lock::{self, Wait};
use crate::sandbox::side::{self, Side, Unattended};
use crate::sandbox::{container_of, now_ms, parked_of, resolve_slug};
use crate::util::{bail, Fail, Result};

/* BACKUPS THAT OUTLIVE DOCKER.

Everything a sandbox holds lives in two Docker volumes, and so did every safety net until now: the workspace timeline,
the conversion journal's pre-images, the parked container. Docker Desktop's "Purge data", a lost WSL disk image or a
`docker system prune --volumes` takes all of them at once. `ic sandbox backup` copies the sandbox's /work and /history
into a restic repository on this machine's own disk, outside Docker (`~/.intentic/backups/<slug>/repo`): incremental,
deduplicated, and encrypted with a key kept apart from it (`~/.intentic/keys/backup-<slug>.key`), so the repository
alone reveals nothing, secrets included, to whatever else reads or syncs that folder. restic runs in its own pinned
image (RESTIC_IMAGE below), so nothing is installed on the host.

Since 2026-11-11 a backup is self-contained: each snapshot also carries the sandbox's at-rest key, sealed under the backup
password (backup_seal.rs), so the repository and its key are all a restore on another machine, or into another sandbox,
needs. And the repository may live elsewhere: a folder or a restic URL saved per sandbox (backup_repo.rs).

Since 2026-12-07 a backup goes into the repository it went into before or nowhere (backup_target.rs): ic makes no folder
but its own, runs `restic init` only where restic says there is no repository and none was ever backed up into, and
stops when a folder's drive is not mounted, or the repository there is another one. */

const RESTIC_IMAGE: &str =
    "restic/restic:0.19.1@sha256:136600b6ff6843d61d355f7f71f460a166429f35de6fd11b568fece3c9a4d510";

/// A background run skips a sandbox whose last full backup is younger than this.
const AUTO_EVERY: Duration = Duration::from_secs(20 * 60 * 60);
/// A backup of a large workspace takes a while the first time; past this something is wrong.
const LIMIT: Duration = Duration::from_secs(3 * 60 * 60);
/// A one-off backup onto a drive (backup_drive.rs): a USB disk reads and writes slower than this machine's own.
const DRIVE_LIMIT: Duration = Duration::from_secs(12 * 60 * 60);

/// Where a consistent copy of the conversation database is taken while the daemon runs (see `stage_database`).
const STAGED_DB: &str = "/history/.ic/backup/conversations.db";

/// Rebuildable or regrowable, and some of it large: never worth a backup's time or disk. `/history/nix` is the Nix store
/// of a container that bound it onto /nix itself (nix_store.rs), rebuilt from the workspace's declaration.
/// (2026-12-15) Measured on the intentic sandbox, every full backup also carried 31 GB of compiler cache
/// (`/history/cache/sccache`, which sets no CACHEDIR.TAG), 14 GB of other projects' clones on the reference shelf
/// (`/work/refs`, cloned from their remotes and never edited), 2.8 GB of the browser profiles' caches (Chromium's
/// `Cache`, `Code Cache`, `GPUCache`, its shaders' and service workers' `CacheStorage`; the cookies and site storage that
/// keep the accounts signed in stay) and 3 GB of base checkouts (`/history/bases`, a commit's files checked out again
/// whenever asked), each new day of the cache pinned by a month of snapshots.
const ALWAYS_EXCLUDED: [&str; 18] = [
    "node_modules",
    ".venv",
    "__pycache__",
    "/src/work/.intentic/local/cache",
    "/src/work/.intentic/local/tmp",
    "/src/history/engines",
    "/src/history/said-index",
    "/src/history/logs",
    "/src/history/offload",
    "/src/history/overlays",
    "/src/history/.pnpm-store",
    "/src/history/.ic/backup-restore",
    "/src/history/nix",
    "/src/history/cache",
    "/src/history/bases",
    "/src/work/refs",
    "/src/work/.intentic/local/browser/**/*Cache",
    "/src/work/.intentic/local/browser/**/CacheStorage",
];

pub fn backups_dir(slug: &str) -> PathBuf {
    intentic_home().join("backups").join(slug)
}

pub fn repo_dir(slug: &str) -> PathBuf {
    backups_dir(slug).join("repo")
}

pub fn key_path(slug: &str) -> PathBuf {
    intentic_home()
        .join("keys")
        .join(format!("backup-{slug}.key"))
}

fn last_path(slug: &str) -> PathBuf {
    backups_dir(slug).join("last-full-backup")
}

/// What ic's own repository of a sandbox takes on this machine's disk, written down whenever it changes (`measure_held`):
/// the listing's `backupBytes`, read far more often than a repository's thousands of packs should be walked.
fn held_path(slug: &str) -> PathBuf {
    backups_dir(slug).join("repo-bytes")
}

/// 32 bytes from the operating system's random source, as hex: the backup password's format since the first backup.
/// (Until 2026-11-11 it was hashed out of the standard library's hasher seeds, which are random but no CSPRNG; keys
/// made that way keep working, since restic only ever reads the file.)
fn random_hex() -> Result<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|err| {
        Fail(format!(
            "the operating system gave no random bytes for a backup key ({err}). Nothing was changed."
        ))
    })?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

/// The sandbox's backup key, made once and kept readable by this user alone. Losing it loses the backups, so it is
/// named when it is made; it never enters the repository it opens.
pub(crate) fn ensure_key(slug: &str) -> Result<PathBuf> {
    let path = key_path(slug);
    if path.exists() {
        if !std::fs::read(&path).is_ok_and(|key| key.trim_ascii().is_empty()) {
            return Ok(path);
        }
        // A run cut off between making the file and writing it. restic takes no empty password, so it opens nothing.
        std::fs::remove_file(&path).map_err(|err| {
            Fail(format!(
                "could not replace the empty key {}: {err}",
                path.display()
            ))
        })?;
    }
    if at_rest::place(&path, random_hex()?.as_bytes())? {
        crate::ui::note(&format!(
            "Made the backup key for {slug}: {}. Keep it with the backups: they cannot be read without it.",
            path.display()
        ));
    }
    Ok(path)
}

/// The volumes a backup reads: what the sandbox's container (live or parked) mounts, else the names the run contract
/// gives them, when docker has them.
fn sources(slug: &str) -> (Option<String>, Option<String>) {
    for container in [container_of(slug), parked_of(slug)] {
        if docker::container_exists(&container) {
            return (
                docker::mount_source(&container, "/work"),
                docker::mount_source(&container, "/history"),
            );
        }
    }
    let named = |name: String| docker::ok(&["volume", "inspect", &name]).then_some(name);
    (
        named(format!("intentic-workspace-{slug}")),
        named(format!("intentic-history-{slug}")),
    )
}

/// A consistent copy of `conversations.db` taken beside it while the daemon writes to it (SQLite's VACUUM INTO reads
/// one snapshot of the database), so the backup never holds a database file and a write-ahead log from two moments.
/// False when the container is not running, in which case nothing writes and the files are backed up as they are.
fn stage_database(container: &str) -> bool {
    if docker::inspect(container, "{{.State.Running}}").as_deref() != Some("true") {
        return false;
    }
    let script = format!(
        "const {{DatabaseSync}}=require('node:sqlite');const fs=require('node:fs');fs.mkdirSync('/history/.ic/backup',{{recursive:true}});fs.rmSync('{STAGED_DB}',{{force:true}});const db=new DatabaseSync('/history/conversations.db');db.exec('PRAGMA busy_timeout=10000');db.exec(\"VACUUM INTO '{STAGED_DB}'\");db.close();"
    );
    docker::exec_ok(container, &["node", "-e", &script])
}

/// The owner of this user's files, for the repository restic (running as root to read the volumes) writes: a backup
/// this user cannot delete without sudo would be a disk they cannot get back.
#[cfg(unix)]
fn owner_ids() -> Option<String> {
    let id = |flag: &str| {
        std::process::Command::new("id")
            .arg(flag)
            .output()
            .ok()
            .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_string())
            .filter(|value| !value.is_empty())
    };
    Some(format!("{}:{}", id("-u")?, id("-g")?))
}

#[cfg(not(unix))]
fn owner_ids() -> Option<String> {
    None
}

/// The worker container's name: per sandbox AND per side (2026-10-05). Both sides of a PC drive one engine, and one
/// shared name meant each side's `rm -f` before its run killed the other side's backup in the middle of it; a name of
/// this side's own is only ever a run of this side's that outlived its ic. Pure.
pub fn worker_name(slug: &str, side: &Side) -> String {
    let side: String = side
        .wire()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect();
    format!("intentic-backup-{slug}-{side}")
}

/// A repository and the password file that opens it.
pub struct Repo {
    pub location: Location,
    pub key: PathBuf,
}

/// Where a sandbox's backups go: the repository saved for it (backup_repo.rs), else this machine's own disk.
pub fn location_of(slug: &str) -> Location {
    backup_repo::saved(slug).unwrap_or_else(|| Location::Folder(repo_dir(slug)))
}

/// Whether a run is a person's or the machine agent's (`--auto`).
#[derive(Clone, Copy, PartialEq, Eq)]
enum Who {
    Person,
    Unattended,
}

/// The repository this run uses, and when it is not the saved one, why. A saved remote repository whose credential
/// variables (backup_repo.rs, `needs`) are missing from this run's environment would fail inside restic: a person is
/// stopped and told which; an unattended run backs up to this machine's own disk (`local`) instead, and says so in its
/// answer, since a daily run that fails quietly is a sandbox that silently stopped being backed up. Pure.
fn location_for_run(
    slug: &str,
    saved: Option<Location>,
    missing: &[String],
    local: PathBuf,
    who: Who,
) -> Result<(Location, Option<String>)> {
    let Some(saved) = saved else {
        return Ok((Location::Folder(local), None));
    };
    if missing.is_empty() {
        return Ok((saved, None));
    }
    let lacking = format!(
        "{} needs {}, which this run's environment does not set",
        saved.spelled(),
        missing.join(", ")
    );
    match who {
        Who::Unattended => {
            let why = format!(
                "{lacking}, so this backup went to this machine's disk ({}) instead",
                local.display()
            );
            Ok((Location::Folder(local), Some(why)))
        }
        Who::Person => bail!(
            "{}",
            crate::ui::explain(
                &format!("Nothing was done: {slug}'s backup repository {lacking}."),
                Some("ic keeps only the names of a repository's credentials, never their values."),
                Some(&format!(
                    "set them and run it again, or `ic sandbox backup {slug} --repo default` to back up to this machine"
                )),
            )
        ),
    }
}

/// location_for_run with what this machine has: the saved repository, and the credential names this process lacks.
fn run_location(slug: &str, who: Who) -> Result<(Location, Option<String>)> {
    let missing = backup_repo::missing(&backup_repo::needs(slug), backup_repo::names_here());
    location_for_run(
        slug,
        backup_repo::saved(slug),
        &missing,
        repo_dir(slug),
        who,
    )
}

/* THE LAST FULL BACKUP, per repository. `last-full-backup` says when the last full backup finished AND into which
repository (`{"at","repo"}`): a remote repository is only known to hold backups by that stamp, and a stamp left by
another repository would make a newly chosen one look backed up already (its first full upload then falls on an update,
and `ic sandbox backups` reads a repository that does not exist). A bare number, from an ic before repositories could
move, is a stamp of this machine's own disk. */

/// The marker's body. Pure.
#[cfg(test)]
fn last_full_body(at: u64, location: &Location) -> String {
    last_full_body_of(at, location, None)
}

/// The marker's body, naming the snapshot when there is one (2026-12-15, read by `lastBackup` in the listing). Pure.
fn last_full_body_of(at: u64, location: &Location, snapshot: Option<&str>) -> String {
    let mut body = json!({ "at": at, "repo": location.spelled() });
    if let Some(snapshot) = snapshot {
        body["snapshot"] = json!(snapshot);
    }
    body.to_string()
}

/// Where a one-off backup onto a drive is stamped (backup_drive.rs), apart from the daily marker it must never move.
pub(crate) fn last_drive_path(slug: &str) -> PathBuf {
    backups_dir(slug).join("last-drive-backup")
}

/// `{at, repo, snapshot}` of a marker's body, None when it names no moment. Pure.
fn last_backup_of(text: &str, local: &std::path::Path) -> Option<Value> {
    let text = text.trim();
    if let Ok(at) = text.parse::<u64>() {
        return Some(json!({ "at": at, "repo": local.to_string_lossy(), "snapshot": null }));
    }
    let value: Value = serde_json::from_str(text).ok()?;
    let at = value["at"].as_u64()?;
    Some(
        json!({ "at": at, "repo": value["repo"], "snapshot": value.get("snapshot").cloned().unwrap_or(Value::Null) }),
    )
}

/// This side's last full backup of a sandbox, daily or onto a drive, whichever is newer: the listing's `lastBackup`.
/// Null when this side has taken none.
pub fn last_backup(slug: &str) -> Value {
    [last_path(slug), last_drive_path(slug)]
        .iter()
        .filter_map(|path| std::fs::read_to_string(path).ok())
        .filter_map(|text| last_backup_of(&text, &repo_dir(slug)))
        .max_by_key(|value| value["at"].as_u64().unwrap_or(0))
        .unwrap_or(Value::Null)
}

/// When the marker says a full backup last finished into `location`; None when it names another. Pure.
fn last_full_into(text: &str, location: &Location, local: &std::path::Path) -> Option<u64> {
    let text = text.trim();
    if let Ok(at) = text.parse::<u64>() {
        return (*location == Location::Folder(local.to_path_buf())).then_some(at);
    }
    let value: Value = serde_json::from_str(text).ok()?;
    (value["repo"].as_str() == Some(location.spelled().as_str()))
        .then(|| value["at"].as_u64())
        .flatten()
}

/// When the marker says a full backup last finished, into whichever repository. Pure.
fn last_full_any(text: &str) -> Option<u64> {
    let text = text.trim();
    text.parse::<u64>().ok().or_else(|| {
        serde_json::from_str::<Value>(text)
            .ok()
            .and_then(|value| value["at"].as_u64())
    })
}

fn last_full(slug: &str, location: &Location) -> Option<u64> {
    let text = std::fs::read_to_string(last_path(slug)).ok()?;
    last_full_into(&text, location, &repo_dir(slug))
}

/// `docker run` of restic with the repository and key mounted, running `script` in the image's shell (restic's image
/// is Alpine) so a folder repository can be handed back to this user afterwards. A folder repository runs with no
/// network at all; a remote one gets the default network, the NAMES of the credential variables set here (docker copies
/// their values, backup_repo.rs), and for sftp this user's ~/.ssh, copied in so ssh accepts its owner and modes.
fn restic(
    slug: &str,
    repo: &Repo,
    mounts: &[String],
    script: &str,
    log: &Log,
) -> Result<docker::Bounded> {
    restic_run(slug, repo, mounts, script, log, Writes::Yes)
}

/// [`restic`] for a backup, which writes into the repository: its folder's disk watched so the run never takes it under
/// its floor (backup_room.rs), and what a stopped run wrote cleared again (`after_stopped`).
fn restic_writing(
    slug: &str,
    repo: &Repo,
    mounts: &[String],
    script: &str,
    log: &Log,
) -> Result<docker::Bounded> {
    let (name, args) = restic_args(slug, repo, mounts, script, Writes::Yes)?;
    log.line(&crate::logfile::command_for_log("docker", &args));
    let guard = guard_for(&name, repo);
    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let ran = docker::capture_bounded(&refs, LIMIT);
    let tripped = guard.and_then(backup_room::Guard::finish);
    let ran = ran?;
    log.line(&ran.stdout);
    log.line(&ran.stderr);
    if ran.timed_out {
        docker::quiet(&["rm", "-f", &name]);
    }
    after_stopped(slug, repo, log, ran.timed_out, tripped)?;
    Ok(ran)
}

/// The watch on a folder repository's disk while `worker` writes into it; None for a remote one, whose room is its host's.
fn guard_for(worker: &str, repo: &Repo) -> Option<backup_room::Guard> {
    match &repo.location {
        Location::Folder(path) => backup_room::Guard::start(worker, path),
        Location::Remote(_) => None,
    }
}

/// A run stopped from outside, by its deadline or by its disk coming down to the floor, leaves its lock and the packs it
/// wrote, which no snapshot holds: a killed backup of 1.4 GB left 700 MB and a lock that refused the next prune for half
/// an hour (2026-12-15). Both are cleared at once, so the disk gets back what the run took. The lock removed is that run's
/// own: this side holds the sandbox's lock (lock.rs) for every run into its repository, and the worker is gone. A run the
/// disk stopped then fails, saying so.
fn after_stopped(
    slug: &str,
    repo: &Repo,
    log: &Log,
    timed_out: bool,
    tripped: Option<backup_room::Tripped>,
) -> Result<()> {
    if (timed_out || tripped.is_some()) && !repo.location.is_remote() {
        let _ = restic(
            slug,
            repo,
            &[],
            "restic unlock --remove-all >/dev/null; restic prune --max-unused unlimited >/dev/null",
            log,
        );
    }
    match tripped {
        Some(backup_room::Tripped { place, floor }) => bail!(
            "{slug}'s backup was stopped: {place} came down to {} free, the least a backup leaves there, and what it had written was cleared again. Free some space, or back up onto another drive with `ic sandbox backup {slug} --to <folder>`.",
            crate::util::human_bytes(floor)
        ),
        None => Ok(()),
    }
}

/// Why a backup into `repo` should not start now: its folder's disk already near the floor (backup_room.rs). A folder
/// that is not there is not measured (its parent's disk is not the drive's), and backup_target.rs says why it is missing.
pub(crate) fn short_of_room(repo: &Location) -> Option<String> {
    match repo {
        Location::Folder(path) if path.is_dir() || path.starts_with(intentic_home()) => {
            backup_room::short_now(path)
        }
        _ => None,
    }
}

/// Whether a restic run may write into a folder repository, which is then handed back to this user (`chown -R`, a
/// walk of every file in it: not paid for a run that only reads).
#[derive(Clone, Copy, PartialEq, Eq)]
enum Writes {
    Yes,
    No,
}

fn restic_run(
    slug: &str,
    repo: &Repo,
    mounts: &[String],
    script: &str,
    log: &Log,
    writes: Writes,
) -> Result<docker::Bounded> {
    let (name, args) = restic_args(slug, repo, mounts, script, writes)?;
    log.line(&crate::logfile::command_for_log("docker", &args));
    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let ran = docker::capture_bounded(&refs, LIMIT)?;
    log.line(&ran.stdout);
    log.line(&ran.stderr);
    if ran.timed_out {
        docker::quiet(&["rm", "-f", &name]);
    }
    Ok(ran)
}

/// The worker's name and its whole `docker run` line.
fn restic_args(
    slug: &str,
    repo: &Repo,
    mounts: &[String],
    script: &str,
    writes: Writes,
) -> Result<(String, Vec<String>)> {
    // Never made here, and never left for docker to make (a bind of a missing folder creates it): a folder that is
    // missing is a drive that is not mounted (backup_target.rs). ic's own is made before this.
    if let Location::Folder(path) = &repo.location {
        if !path.is_dir() {
            bail!(
                "{}",
                target_refused(
                    slug,
                    &repo.location,
                    &format!("{} is not there", path.display())
                )
            );
        }
    }
    let here = side::here();
    let name = worker_name(slug, &here);
    docker::quiet(&["rm", "-f", &name]);
    let labels = crate::sandbox::labels::args(
        slug,
        crate::sandbox::labels::Kind::BackupWorker,
        &here.wire(),
    );
    let key_mount = docker::bind_spec(&repo.key, "/key:ro")?;
    let mut setup: Vec<String> = Vec::new();
    match &repo.location {
        Location::Folder(path) => {
            setup.extend([
                "--network".to_string(),
                "none".to_string(),
                "-e".to_string(),
                "RESTIC_REPOSITORY=/repo".to_string(),
                "-v".to_string(),
                docker::bind_spec(path, "/repo")?,
            ]);
        }
        Location::Remote(url) => {
            setup.extend(["-e".to_string(), format!("RESTIC_REPOSITORY={url}")]);
            setup.extend(backup_repo::passed_env(
                std::env::vars_os().map(|(name, _)| name.to_string_lossy().to_string()),
            ));
            if let Some(ssh) = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
                .filter(|home| !home.is_empty())
                .map(|home| PathBuf::from(home).join(".ssh"))
                .filter(|ssh| repo.location.is_sftp() && ssh.is_dir())
            {
                setup.extend(["-v".to_string(), docker::bind_spec(&ssh, "/host-ssh:ro")?]);
            }
        }
    }
    let ssh = if repo.location.is_sftp() {
        "if [ -d /host-ssh ]; then mkdir -p /root/.ssh && cp -R /host-ssh/. /root/.ssh/ && chmod -R go-rwx /root/.ssh; fi; "
    } else {
        ""
    };
    let chown = owner_ids()
        .filter(|_| !repo.location.is_remote() && writes == Writes::Yes)
        .map(|ids| format!(" ; status=$?; chown -R {ids} /repo; exit $status"))
        .unwrap_or_default();
    let full_script = format!("{ssh}{script}{chown}");
    let mut args: Vec<String> = vec!["run".into()];
    args.extend(labels.iter().cloned());
    args.extend(["--rm".into(), "--name".into(), name.clone()]);
    args.extend(setup);
    // (2026-12-15) restic's best compression (zstd at its strongest level) rather than its fast default: a backup's disk
    // matters more than its minutes, and only what changed since the last snapshot is compressed at all. A prune repacks
    // at the same level.
    args.extend([
        "-e".into(),
        "RESTIC_PASSWORD_FILE=/key".into(),
        "-e".into(),
        "RESTIC_COMPRESSION=max".into(),
        "-v".into(),
        key_mount,
    ]);
    for mount in mounts {
        args.extend(["-v".into(), mount.clone()]);
    }
    args.extend([
        "--entrypoint".into(),
        "sh".into(),
        RESTIC_IMAGE.into(),
        "-c".into(),
        full_script,
    ]);
    Ok((name, args))
}

/// Single-quoted for the image's shell.
fn quoted(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

/// The restic command lines a backup runs, pure over what it knows, so the paths and exclusions are asserted.
/// `sealed` is the at-rest key sealed under the backup password (backup_seal.rs), written into the worker's own
/// filesystem and backed up in the same snapshot; None when the sandbox has no at-rest key, and then nothing is.
/// SEALED_DIR is in every snapshot, empty when nothing sealed rides in it (2026-12-15): restic reads again every file of
/// a run whose paths differ from the last snapshot's (its parent is the newest snapshot of the same paths), so a key or a
/// definition there one day and not the next cost a re-read of the whole sandbox each time.
pub fn backup_script(
    slug: &str,
    database_staged: bool,
    reason: &str,
    sealed: Option<&str>,
    progress: bool,
) -> String {
    let mut excludes: Vec<&str> = ALWAYS_EXCLUDED.to_vec();
    // The live database files are replaced by the consistent copy when there is one.
    if database_staged {
        excludes.extend_from_slice(&[
            "/src/history/conversations.db",
            "/src/history/conversations.db-wal",
            "/src/history/conversations.db-shm",
        ]);
    }
    let paths = "/src/work /src/history";
    let exclude_args: String = excludes
        .iter()
        .map(|path| format!(" --exclude {}", quoted(path)))
        .collect();
    let stage_key = match sealed {
        Some(sealed) => format!(
            "mkdir -p {dir} && printf '%s' {} > {file} && ",
            quoted(sealed),
            dir = backup_seal::SEALED_DIR,
            file = backup_seal::SEALED_FILE,
        ),
        None => format!("mkdir -p {} && ", backup_seal::SEALED_DIR),
    };
    let key_path = format!(" {}", backup_seal::SEALED_DIR);
    // Without --quiet restic's JSON says where it is (a status line at RESTIC_PROGRESS_FPS), read for a drive backup's
    // progress (backup_drive.rs); the daily run keeps quiet.
    let quiet = if progress { "" } else { " --quiet" };
    format!(
        "{stage_key}restic backup --json{quiet} --host {} --tag intentic --tag {} --exclude-caches{exclude_args} {paths}{key_path}",
        quoted(slug),
        quoted(reason),
    )
}

/// The snapshot id restic's JSON summary names.
fn snapshot_of(stdout: &str) -> Option<String> {
    stdout
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .find(|line| line["message_type"] == "summary")
        .and_then(|summary| {
            summary["snapshot_id"]
                .as_str()
                .map(|id| id.chars().take(8).collect())
        })
}

/// The sentence a backup refused for its repository stops with: one line, since the machine agent's daily round logs
/// a failed run's last line. Pure.
fn target_refused(slug: &str, location: &Location, why: &str) -> String {
    format!(
        "Nothing was backed up: {slug}'s backup repository {} cannot be used ({why}). Nothing was written anywhere else; \
         mount it and back up again, or choose another with `ic sandbox backup {slug} --repo <where>`.",
        location.spelled()
    )
}

/// Make sure `repo` is the repository this sandbox backs up into, before anything is written (backup_target.rs): ic's
/// own folder is made when missing and no other is, a folder on another filesystem than recorded is refused, restic is
/// asked what is there, a repository is made only where restic says there is none and none was backed up into before,
/// and what it is gets recorded. ic's own folder is under its home, on this machine's own disk, which is never
/// unmounted: there the rules only record, and a repository deleted by hand is made again.
fn open_repository(slug: &str, repo: &Repo, log: &Log) -> Result<()> {
    let home = intentic_home();
    let known = backup_target::recorded_in(&home, slug, &repo.location);
    let ours = repo.location == Location::Folder(repo_dir(slug));
    let rules = if ours { None } else { known.as_ref() };
    let mut filesystem = None;
    if let Location::Folder(path) = &repo.location {
        if ours && !path.is_dir() {
            std::fs::create_dir_all(path)?;
        }
        let exists = path.is_dir();
        filesystem = exists.then(|| backup_target::filesystem_of(path)).flatten();
        if let Some(why) =
            backup_target::folder_problem(path, exists, ours, rules, filesystem.as_deref())
        {
            bail!("{}", target_refused(slug, &repo.location, &why));
        }
    }
    let expected = !ours && last_full(slug, &repo.location).is_some();
    let asked = restic_run(slug, repo, &[], "restic cat config", log, Writes::No)?;
    let config = backup_target::config_of(
        (!asked.timed_out).then_some(asked.code).flatten(),
        &asked.stdout,
    );
    let id = match backup_target::opened(rules, expected, config) {
        Ok(Opened::Use(id)) => id,
        Ok(Opened::Initialise) => {
            let made = restic(
                slug,
                repo,
                &[],
                "restic init >/dev/null && restic cat config",
                log,
            )?;
            match backup_target::config_of(
                (!made.timed_out).then_some(made.code).flatten(),
                &made.stdout,
            ) {
                backup_target::Config::Found(id) => id,
                _ => bail!(
                    "{}",
                    target_refused(
                        slug,
                        &repo.location,
                        &format!(
                            "restic could not make a repository there; its log is {}",
                            log.path.display()
                        )
                    )
                ),
            }
        }
        Err(why) => bail!(
            "{}",
            target_refused(
                slug,
                &repo.location,
                &format!("{why}; restic's log is {}", log.path.display())
            )
        ),
    };
    let identity = Identity {
        repo: repo.location.spelled(),
        repository_id: id,
        filesystem: filesystem
            .or_else(|| known.as_ref().and_then(|known| known.filesystem.clone())),
    };
    if known.as_ref() != Some(&identity) {
        if let Err(Fail(why)) = backup_target::record_in(&home, slug, &identity) {
            crate::ui::warn(&format!(
                "{slug}'s backup repository was not recorded, so a later run cannot tell it from another: {why}"
            ));
        }
    }
    Ok(())
}

/// Every snapshot of this sandbox but the newest forgotten and pruned (`forget_script`). Never stopped at the disk's
/// floor, since it is what gives the disk back: with the disk already near it the prune only deletes, rather than first
/// writing the packs it repacks.
pub(crate) fn forget_old(slug: &str, repo: &Repo, log: &Log) {
    let tight = short_of_room(&repo.location).is_some();
    let _ = restic(slug, repo, &[], &forget_script(slug, tight), log);
}

/// ONE BACKUP PER REPOSITORY (2026-12-15). A repository keeps the newest snapshot of the sandbox and nothing else: what a
/// backup is for is getting the sandbox back after its disk or Docker's is lost, and a sandbox's own timeline already
/// holds its history. Until then the daily ones kept the last three, a week of dailies and a month of weeklies, and the
/// quick ones before an update three more: on a 256 GB drive with 100 GB of work that was the disk's free space gone in a
/// month. The newest snapshot is kept until the next one has finished, so a run that fails leaves the last one whole.
///
/// Grouped by host alone, with no path filter: restic's own grouping is by host AND the exact set of paths, and a set that
/// changed (the sealed key's /src/ic added on 2026-11-11, the quick pre-update ones' /src/work/.intentic) left the older
/// snapshots a series of their own that `--keep-last` never reaches. Then one prune, which on a `tight` disk deletes what
/// nothing holds and repacks nothing. Pure.
pub fn forget_script(slug: &str, tight: bool) -> String {
    let host = quoted(slug);
    let prune = if tight {
        "restic prune --max-unused unlimited"
    } else {
        "restic prune"
    };
    format!("restic forget --host {host} --group-by host --keep-last 1 >/dev/null && {prune} >/dev/null")
}

/// How many snapshots ic's own repository of a sandbox holds, read off its folder (restic writes one file per snapshot).
fn snapshots_held(slug: &str) -> usize {
    std::fs::read_dir(repo_dir(slug).join("snapshots"))
        .map(|entries| entries.flatten().count())
        .unwrap_or(0)
}

/// Measure ic's own repository of a sandbox and write the size down for the listing. The bytes it holds now.
pub(crate) fn measure_held(slug: &str) -> u64 {
    let bytes = dir_size(&repo_dir(slug));
    let _ = std::fs::write(held_path(slug), bytes.to_string());
    bytes
}

/// What ic's own repository of a sandbox takes on this machine's disk, as last measured; None where there is none, or it
/// was never measured (tidy measures it). The listing's `backupBytes`.
pub fn held_bytes(slug: &str) -> Option<u64> {
    if !repo_dir(slug).join("config").exists() {
        return None;
    }
    std::fs::read_to_string(held_path(slug))
        .ok()
        .and_then(|text| text.trim().parse().ok())
}

/// Whether the newest snapshot in ic's own repository is the one the last full backup finished with. A run that failed
/// can leave one that lacks files, and before an update ic once took snapshots of its state alone: with either on top,
/// letting the others go would let the sandbox's only whole backup go.
fn newest_is_whole(slug: &str) -> bool {
    let local = repo_dir(slug);
    let Ok(text) = std::fs::read_to_string(last_path(slug)) else {
        return false;
    };
    let Some(marked) = last_full_into(&text, &Location::Folder(local.clone()), &local) else {
        return false;
    };
    let Ok(held) = std::fs::read_dir(local.join("snapshots")) else {
        return false;
    };
    let mut newest: Option<(u64, String)> = None;
    let mut tied = false;
    for entry in held {
        let taken = entry.and_then(|entry| Ok((entry.metadata()?.modified()?, entry.file_name())));
        let Ok((at, id)) = taken else {
            return false;
        };
        let at = at
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |since| since.as_millis() as u64);
        let last = newest.as_ref().map(|(last, _)| *last);
        tied = last == Some(at) || (tied && last > Some(at));
        if last < Some(at) {
            newest = Some((at, id.to_string_lossy().to_string()));
        }
    }
    // Copied without their times: which one restic would keep is not known here.
    let Some((at, id)) = newest.filter(|_| !tied) else {
        return false;
    };
    match last_backup_of(&text, &local)
        .and_then(|marker| Some(marker["snapshot"].as_str()?.to_string()))
    {
        Some(snapshot) => id.starts_with(&snapshot),
        None => at <= marked,
    }
}

/// A repository from before one backup was all one kept trimmed to its newest snapshot, and every one measured (tidy.rs,
/// daily). Some(bytes given back) when it was trimmed; None when it held one or none, has no key here, or its newest
/// snapshot is not known to be a whole backup, which the next backup that finishes settles.
pub(crate) fn trim_to_one(slug: &str) -> Option<u64> {
    let repo = Repo {
        location: Location::Folder(repo_dir(slug)),
        key: key_path(slug),
    };
    if snapshots_held(slug) <= 1 || !repo.key.exists() || !newest_is_whole(slug) {
        if held_bytes(slug).is_none() && repo_dir(slug).join("config").exists() {
            measure_held(slug);
        }
        return None;
    }
    let before = dir_size(&repo_dir(slug));
    let log = Log::create_named("backup", &format!("backup-{slug}")).ok()?;
    forget_old(slug, &repo, &log);
    let after = measure_held(slug);
    (snapshots_held(slug) <= 1).then(|| before.saturating_sub(after))
}

/// A one-off drive repository opened, or made where the folder holds none (backup_drive.rs). Nothing is recorded: it
/// is never the daily target. A repository there that this sandbox's key does not open is refused, never made over.
pub(crate) fn open_one_off(slug: &str, repo: &Repo, log: &Log) -> Result<()> {
    let ran = restic(
        slug,
        repo,
        &[],
        "if [ -f /repo/config ]; then restic cat config >/dev/null; else restic init >/dev/null; fi",
        log,
    )?;
    if ran.timed_out || ran.code != Some(0) {
        bail!(
            "the repository in {} does not open with {slug}'s backup key here (it was made with another one: open the recovery kit that holds it with `ic sandbox backup-kit-open`), or restic could not make one there. restic's log is {}.",
            repo.location.spelled(),
            log.path.display()
        );
    }
    Ok(())
}

/// Why a folder repository this sandbox has backed up into is not there now, if it is not: what a run that would only
/// read it, or skip it, says rather than "no backups yet".
fn folder_gone(slug: &str, location: &Location) -> Option<String> {
    let Location::Folder(path) = location else {
        return None;
    };
    if *path == repo_dir(slug) {
        return None;
    }
    let backed_up = backup_target::recorded_in(&intentic_home(), slug, location).is_some()
        || last_full(slug, location).is_some();
    (backed_up && !path.join("config").exists()).then(|| {
        format!(
            "{slug}'s backup repository {} is not there, so the drive or share it is on is not mounted",
            path.display()
        )
    })
}

/// What one backup run wrote: its snapshot, the bytes it read (restic's summary), and the container it was taken of
/// (empty when the sandbox has only its volumes here).
pub(crate) struct Taken {
    pub snapshot: String,
    pub bytes: Option<u64>,
    pub container: String,
}

/// Take a backup into `location`, the one it keeps from then on. Returns the snapshot id. The caller holds the sandbox's
/// lock.
fn take(slug: &str, reason: &str, location: Location) -> Result<String> {
    if sources(slug).0.is_none() || sources(slug).1.is_none() {
        bail!("{slug} has no workspace and history volumes on this machine to back up.");
    }
    let log = Log::create_named("backup", &format!("backup-{slug}"))?;
    let repo = Repo {
        location,
        key: ensure_key(slug)?,
    };
    open_repository(slug, &repo, &log)?;
    let Taken {
        snapshot,
        container,
        ..
    } = take_into(slug, reason, &repo, &log, None)?;
    // Said on the sandbox's own volume, where every side reads it: tidy on another side removes its own stale copy of
    // this sandbox once this, the keeping side's, is newer than it (tidy.rs).
    if !container.is_empty() {
        let _ = inside::write_stamped(
            &container,
            BACKUP_FILE,
            &backup_body(&side::here(), &snapshot),
        );
    }
    let _ = std::fs::write(
        last_path(slug),
        last_full_body_of(now_ms(), &repo.location, Some(&snapshot)),
    );
    forget_old(slug, &repo, &log);
    if repo.location == Location::Folder(repo_dir(slug)) {
        measure_held(slug);
    }
    Ok(snapshot)
}

/// One backup of the sandbox's volumes into an opened repository: its at-rest key and its definition sealed into the
/// snapshot (backup_seal.rs), the conversation database staged consistently. `progress`, when given, is handed restic's
/// status lines as they come (a drive backup's), and the run is then streamed rather than captured.
pub(crate) fn take_into(
    slug: &str,
    reason: &str,
    repo: &Repo,
    log: &Log,
    progress: Option<&mut dyn FnMut(&Value)>,
) -> Result<Taken> {
    let (work, history) = sources(slug);
    let (Some(work), Some(history)) = (work, history) else {
        bail!("{slug} has no workspace and history volumes on this machine to back up.");
    };
    if let Some(why) = short_of_room(&repo.location) {
        bail!(
            "Nothing was backed up: {why}. Free some space, or back up onto another drive with `ic sandbox backup {slug} --to <folder>`."
        );
    }
    let container = [container_of(slug), parked_of(slug)]
        .into_iter()
        .find(|name| docker::container_exists(name))
        .unwrap_or_default();
    let sealed = sealed_key(slug, &container, repo, log);
    let definition = sealed_definition(slug, repo, log);
    let staged = !container.is_empty() && stage_database(&container);
    let mut mounts = vec![
        format!("{work}:/src/work:ro"),
        format!("{history}:/src/history:ro"),
    ];
    if let Some(file) = &definition {
        mounts.push(docker::bind_spec(
            file,
            &format!("{}:ro", backup_seal::DEFINITION_FILE),
        )?);
    }
    let streamed = progress.is_some();
    let script = backup_script(slug, staged, reason, sealed.as_deref(), streamed);
    let ran = match progress {
        Some(progress) => restic_streamed(slug, repo, &mounts, &script, log, progress),
        None => restic_writing(slug, repo, &mounts, &script, log),
    };
    if let Some(file) = &definition {
        let _ = std::fs::remove_file(file);
    }
    if staged {
        docker::exec_ok(&container, &["rm", "-f", STAGED_DB]);
    }
    let ran = ran?;
    if ran.timed_out || ran.code != Some(0) {
        bail!(
            "the backup of {slug} did not finish{}. Log: {}",
            if ran.timed_out { " in time" } else { "" },
            log.path.display()
        );
    }
    Ok(Taken {
        snapshot: snapshot_of(&ran.stdout).unwrap_or_else(|| "saved".to_string()),
        bytes: bytes_of(&ran.stdout),
        container,
    })
}

/// The bytes restic's JSON summary says the backup read.
fn bytes_of(stdout: &str) -> Option<u64> {
    stdout
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .find(|line| line["message_type"] == "summary")
        .and_then(|summary| summary["total_bytes_processed"].as_u64())
}

/// The sandbox's definition (device_move/from_backup.rs) sealed under the backup password, in a file under this
/// sandbox's backups folder (a path the engine can bind, as it binds the repository) for the worker to mount at
/// DEFINITION_FILE. None, said in the log, when it cannot be read: the backup still goes, restorable with `--into`.
fn sealed_definition(slug: &str, repo: &Repo, log: &Log) -> Option<PathBuf> {
    let definition = crate::sandbox::device_move::from_backup::definition_of(slug, log)?;
    let password = std::fs::read(&repo.key).ok()?;
    let sealed =
        match backup_seal::seal_definition(backup_seal::password_of(&password), &definition) {
            Ok(sealed) => sealed,
            Err(Fail(why)) => {
                log.line(&format!(
                    "the sandbox's definition was not sealed into this backup: {why}"
                ));
                return None;
            }
        };
    let file = backups_dir(slug).join(format!("definition-{}.sealed.json", now_ms()));
    std::fs::create_dir_all(backups_dir(slug)).ok()?;
    std::fs::write(&file, sealed.to_string()).ok()?;
    Some(file)
}

/// [`restic`] with its output read as it comes: each JSON status line handed to `progress` (and kept out of the log, a
/// multi-hour backup's worth of them), the rest kept as the run's stdout. The deadline is a drive's: a first backup of a
/// large workspace onto a USB disk takes hours, past it the worker is removed. Its disk is watched as `restic_writing`
/// watches it.
fn restic_streamed(
    slug: &str,
    repo: &Repo,
    mounts: &[String],
    script: &str,
    log: &Log,
    progress: &mut dyn FnMut(&Value),
) -> Result<docker::Bounded> {
    use std::io::BufRead;
    let (name, mut args) = restic_args(slug, repo, mounts, script, Writes::Yes)?;
    // One status line every two seconds: restic's JSON default is sixty a second.
    args.splice(
        1..1,
        ["-e".to_string(), "RESTIC_PROGRESS_FPS=0.5".to_string()],
    );
    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    log.line(&crate::logfile::command_for_log("docker", &args));
    let mut command = docker::command(&refs);
    command
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    let guard = guard_for(&name, repo);
    let mut child = command
        .spawn()
        .map_err(|err| Fail(format!("could not run docker: {err}")))?;
    let stderr = child.stderr.take().expect("stderr was piped");
    let err_reader = std::thread::spawn(move || {
        let mut text = String::new();
        let _ = std::io::Read::read_to_string(&mut std::io::BufReader::new(stderr), &mut text);
        text
    });
    let (done, deadline) = std::sync::mpsc::channel::<()>();
    let timed_out = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let watchdog = {
        let (name, timed_out) = (name.clone(), timed_out.clone());
        std::thread::spawn(move || {
            if let Err(std::sync::mpsc::RecvTimeoutError::Timeout) =
                deadline.recv_timeout(DRIVE_LIMIT)
            {
                timed_out.store(true, std::sync::atomic::Ordering::SeqCst);
                docker::quiet(&["rm", "-f", &name]);
            }
        })
    };
    let mut stdout = String::new();
    for line in std::io::BufReader::new(child.stdout.take().expect("stdout was piped"))
        .lines()
        .map_while(std::result::Result::ok)
    {
        match serde_json::from_str::<Value>(&line) {
            Ok(status) if status["message_type"] == "status" => progress(&status),
            _ => {
                stdout.push_str(&line);
                stdout.push('\n');
            }
        }
    }
    let status = child
        .wait()
        .map_err(|err| Fail(format!("docker did not finish: {err}")))?;
    let _ = done.send(());
    let _ = watchdog.join();
    let tripped = guard.and_then(backup_room::Guard::finish);
    let stderr = err_reader.join().unwrap_or_default();
    log.line(&stdout);
    log.line(&stderr);
    let timed_out = timed_out.load(std::sync::atomic::Ordering::SeqCst);
    after_stopped(slug, repo, log, timed_out, tripped)?;
    Ok(docker::Bounded {
        code: status.code(),
        timed_out,
        stdout,
        stderr,
    })
}

/// The at-rest key the sandbox's stores are encrypted with, sealed under the backup password: the file its container
/// mounts (live or parked), else ic's own key for it. None when it has none (encryption at rest off), or when this
/// machine cannot read the one it mounts (a volume, a file out of its sight), which the log says. The plaintext key is
/// read here and sealed in memory; it is written nowhere.
fn sealed_key(slug: &str, container: &str, repo: &Repo, log: &Log) -> Option<String> {
    let mounted = (!container.is_empty())
        .then(|| docker::inspect(container, "{{json .}}"))
        .flatten()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|inspect| at_rest::key_file(&inspect))
        .map(|file| at_rest::local_path_of(&file));
    let mounts_key =
        !container.is_empty() && docker::mount_source(container, at_rest::KEY_MOUNT).is_some();
    let file = match mounted {
        Some(file) => file,
        None if mounts_key => {
            log.line("the container's at-rest key is not a file this machine can read: this backup carries no key");
            return None;
        }
        // Mounting none, it may still have ic's own (a stopped sandbox's volumes, a container made again since).
        None => at_rest::sandbox_key(slug),
    };
    let content = match std::fs::read(&file) {
        Ok(content) => content,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound && !mounts_key => return None,
        Err(err) => {
            log.line(&format!(
                "the at-rest key {} could not be read ({err}): this backup carries no key",
                file.display()
            ));
            return None;
        }
    };
    let password = std::fs::read(&repo.key).ok()?;
    match backup_seal::seal(backup_seal::password_of(&password), &content) {
        Ok(sealed) => Some(sealed.to_string()),
        Err(Fail(why)) => {
            log.line(&format!(
                "the at-rest key was not sealed into this backup: {why}"
            ));
            None
        }
    }
}

/// Where the last backup of a sandbox is said, on its own volume.
pub const BACKUP_FILE: &str = "/history/.ic/backup.json";

/// What `backup.json` says: which side took the backup, when (the container's clock), and which snapshot. Every backup
/// is a full one since 2026-12-15; `scope` stays for the readers of before, to whom "state" was the pre-update one. Pure.
pub fn backup_body(side: &Side, snapshot: &str) -> Value {
    json!({
        "side": side.platform,
        "env": side.env,
        "at": inside::NOW,
        "snapshot": snapshot,
        "scope": "full",
    })
}

/// Which side's backup a sandbox's `backup.json` names, and when it was taken. Pure.
pub fn backup_of(value: &Value) -> Option<(Side, u64)> {
    let platform = value["side"].as_str().filter(|side| !side.is_empty())?;
    Some((
        Side::new(platform, value["env"].as_str()),
        value["at"].as_u64()?,
    ))
}

/// The last backup any side said it took of this sandbox, off its volume.
pub fn last_said(slug: &str) -> Option<(Side, u64)> {
    let holder = inside::holder(slug)?;
    match inside::read(&holder, BACKUP_FILE) {
        Read::Found(value) => backup_of(&value),
        _ => None,
    }
}

/// When this side last backed this sandbox up: the stamp a full backup leaves, else the moment its repository last
/// took a snapshot (an older ic left no stamp). None when there is no repository here at all.
pub fn last_here(slug: &str) -> Option<u64> {
    if let Some(stamp) = std::fs::read_to_string(last_path(slug))
        .ok()
        .and_then(|text| last_full_any(&text))
    {
        return Some(stamp);
    }
    let repo = repo_dir(slug);
    [repo.join("snapshots"), repo]
        .iter()
        .find_map(|path| {
            std::fs::metadata(path)
                .and_then(|meta| meta.modified())
                .ok()
        })
        .and_then(|at| at.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|since| since.as_millis() as u64)
}

/// The sandboxes this side holds backups of: a folder under `backups/`, or a key without one.
pub fn held_here() -> Vec<String> {
    let mut slugs: Vec<String> = Vec::new();
    let mut add = |slug: String| {
        if !slug.is_empty() && !slugs.contains(&slug) {
            slugs.push(slug);
        }
    };
    if let Ok(entries) = std::fs::read_dir(intentic_home().join("backups")) {
        for entry in entries.flatten() {
            if entry.path().is_dir() {
                add(entry.file_name().to_string_lossy().to_string());
            }
        }
    }
    if let Ok(entries) = std::fs::read_dir(intentic_home().join("keys")) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if let Some(slug) = name
                .strip_prefix("backup-")
                .and_then(|rest| rest.strip_suffix(".key"))
            {
                add(slug.to_string());
            }
        }
    }
    slugs.sort();
    slugs
}

/// This side's backups of a sandbox gone, repository and key. Ok(bytes the repository held) when nothing is left.
pub fn discard(slug: &str) -> std::result::Result<u64, String> {
    let dir = backups_dir(slug);
    let size = dir_size(&dir);
    if dir.exists() {
        std::fs::remove_dir_all(&dir).map_err(|err| format!("{}: {err}", dir.display()))?;
    }
    let key = key_path(slug);
    if key.exists() {
        std::fs::remove_file(&key).map_err(|err| format!("{}: {err}", key.display()))?;
    }
    Ok(size)
}

fn dir_size(path: &std::path::Path) -> u64 {
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        return 0;
    };
    if !meta.is_dir() {
        return meta.len();
    }
    std::fs::read_dir(path)
        .map(|entries| entries.flatten().map(|entry| dir_size(&entry.path())).sum())
        .unwrap_or(0)
}

/// Why a background backup should not run now, if it should not. Pure over what it is given. `stopped_at` is when the
/// sandbox's container last stopped, while it is stopped (None while it runs, or for one never started): a sandbox that
/// sleeps most of the day is still backed up once after each time it ran, and one that stays stopped is not read again
/// every day for nothing (2026-12-15: the machine agent used to take running sandboxes only, so one asleep at its daily
/// round, most of rog's, was never backed up at all).
pub fn auto_skip(
    last_full: Option<u64>,
    now: u64,
    disk_short: bool,
    swapping: bool,
    stopped_at: Option<u64>,
) -> Option<&'static str> {
    if swapping {
        return Some("a swap is in flight");
    }
    if disk_short {
        return Some("this machine is short of disk; `ic sandbox backup` by hand still takes one");
    }
    if let (Some(last), Some(stopped)) = (last_full, stopped_at) {
        if last >= stopped {
            return Some("it has been stopped since its last backup, so nothing changed");
        }
    }
    if last_full.is_some_and(|last| now.saturating_sub(last) < AUTO_EVERY.as_millis() as u64) {
        return Some("a backup ran within the last day");
    }
    None
}

/// When the sandbox's container stopped, while it is stopped: docker's `State.FinishedAt`. None while it runs, when there
/// is no container, or when it never ran (docker's zero time), which all leave the daily rule alone.
fn stopped_at(slug: &str) -> Option<u64> {
    let state = docker::inspect(
        &container_of(slug),
        "{{.State.Running}}|{{.State.FinishedAt}}",
    )?;
    let (running, finished) = state.trim().split_once('|')?;
    if running == "true" {
        return None;
    }
    crate::sandbox::fix::clock::rfc3339_ms(finished)
}

/// What `--repo default` says: back to this machine's own disk.
pub const DEFAULT_REPO: &str = "default";

/// `ic sandbox backup [slug] [--repo <where>] [--auto] [--json]`. `--repo` is kept for the sandbox (backup_repo.rs), and
/// every later backup of it, the unattended ones included, goes there.
pub fn run(slug: Option<String>, repo: Option<String>, auto: bool, as_json: bool) -> Result<()> {
    docker::require_daemon()?;
    let slug = resolve_slug(slug, "ic sandbox backup")?;
    if let Some(raw) = &repo {
        let location = (raw.trim() != DEFAULT_REPO)
            .then(|| backup_repo::parse(raw))
            .transpose()?;
        if let Some(Location::Folder(path)) = &location {
            if !path.is_dir() {
                bail!(
                    "{}",
                    crate::ui::explain(
                        &format!("Nothing was changed: {} does not exist.", path.display()),
                        Some("ic never makes a backup folder outside its own: one that is missing is a drive or share that is not mounted, and making it would put the backups on this machine's own disk."),
                        Some("mount the drive, make the folder on it, then run this again."),
                    )
                );
            }
        }
        backup_repo::save(&slug, location.as_ref())?;
        if !as_json {
            crate::ui::note(&format!(
                "{slug}'s backups go to {} from now on.",
                location_of(&slug).spelled()
            ));
        }
    }
    let who = if auto { Who::Unattended } else { Who::Person };
    let (location, fell_back) = run_location(&slug, who)?;
    let shown = location.spelled();
    // The daily backup of a sandbox is its own side's: the other side's machine agent backs it up into its own repo,
    // for as long as it looks after it (side.rs).
    let unattended = if auto {
        side::unattended(&slug)
    } else {
        Unattended::Ours
    };
    let adopted = match &unattended {
        Unattended::Adopted(adoption) => Some(adoption.clone()),
        _ => None,
    };
    let say = |result: &str, snapshot: Option<&str>, reason: Option<&str>| {
        // A backup that went to this machine's disk instead of the saved repository is its own result, so the machine
        // agent's log line carries the reason (its backupNews shows the reason of any result but "done").
        let result = if snapshot.is_some() && fell_back.is_some() {
            "fell-back"
        } else {
            result
        };
        let reason = reason.or(snapshot.and(fell_back.as_deref()));
        if as_json {
            let mut line = json!({"slug": slug, "result": result});
            if let Some(adoption) = &adopted {
                line["adopted"] = adoption.json();
            }
            if let Some(snapshot) = snapshot {
                line["snapshot"] = json!(snapshot);
                line["repo"] = json!(shown);
            }
            if let Some(reason) = reason {
                line["reason"] = json!(reason);
            }
            // allow(terminal-output): the --json answer, one line the machine agent's daily backup reads.
            println!("{line}");
        } else if let Some(snapshot) = snapshot {
            if let Some(adoption) = &adopted {
                crate::ui::note(&format!("{slug}: {}", adoption.sentence()));
            }
            if let Some(why) = &fell_back {
                crate::ui::warn(&format!("{slug}'s saved repository {why}."));
            }
            crate::ui::done(&format!(
                "Backed up {slug} (snapshot {snapshot}) to {shown}."
            ));
            crate::ui::later(&[("see them".to_string(), format!("ic sandbox backups {slug}"))]);
        } else {
            crate::ui::quiet(&format!(
                "No backup of {slug} this time: {}.",
                reason.unwrap_or("skipped")
            ));
        }
    };
    if let Unattended::Theirs(side) = &unattended {
        say("elsewhere", None, Some(&side::sentence(side)));
        return Ok(());
    }
    // The keeper's own round is also its heartbeat (side.rs), beside the one its fix sweep writes.
    if auto && unattended == Unattended::Ours {
        side::beat(&slug);
    }
    let Some(_held) = lock::hold(&slug, if auto { Wait::Skip } else { Wait::Block })? else {
        say("skipped", None, Some("another ic run is working on it"));
        return Ok(());
    };
    if auto {
        let last = last_full(&slug, &location);
        let disk_short = matches!(
            checks::check_disk(),
            checks::Outcome::Warn { .. } | checks::Outcome::Fail { .. }
        );
        let swapping = record::read(&slug)
            .ok()
            .and_then(|record| record.swap)
            .is_some_and(|swap| swap.phase == Phase::Cutover);
        if let Some(reason) = auto_skip(last, now_ms(), disk_short, swapping, stopped_at(&slug)) {
            say("skipped", None, Some(reason));
            return Ok(());
        }
        // The repository's own disk, which Docker's is not always (a drive, the Windows drive under WSL's): a daily
        // run that would leave it under its floor waits for room as one on a short Docker disk does (backup_room.rs).
        if let Some(why) = short_of_room(&location) {
            say("skipped", None, Some(why.as_str()));
            return Ok(());
        }
    }
    let snapshot = take(&slug, if auto { "daily" } else { "manual" }, location)?;
    say("done", Some(&snapshot), None);
    Ok(())
}

/// `ic sandbox backup-delete <slug> [--json]` (2026-12-15): the backup this device keeps of a sandbox on its own disk
/// (`~/.intentic/backups/<slug>/repo`) deleted, what the editor's Backups section offers beside its size. Its key stays,
/// since a backup onto a drive opens with it, and so does a repository saved elsewhere (`--repo`), which is not on this
/// disk. The slug is taken as given: a sandbox removed from here may have left its backup behind.
pub fn delete_here(slug: String, as_json: bool) -> Result<()> {
    let _held = lock::hold_for_person(&slug)?;
    let repo = repo_dir(&slug);
    let bytes = dir_size(&repo);
    let had = repo.exists();
    if had {
        std::fs::remove_dir_all(&repo).map_err(|err| {
            Fail(format!(
                "{slug}'s backup in {} was not deleted ({err}); part of it may be gone, so back it up again before relying on it.",
                repo.display()
            ))
        })?;
    }
    let _ = std::fs::remove_file(held_path(&slug));
    // The stamp of a backup into this folder goes with it, so a daily run takes a new one; one naming a saved repository
    // elsewhere stays.
    let ours = Location::Folder(repo.clone());
    if std::fs::read_to_string(last_path(&slug))
        .ok()
        .is_some_and(|text| last_full_into(&text, &ours, &repo).is_some())
    {
        let _ = std::fs::remove_file(last_path(&slug));
    }
    if as_json {
        // allow(terminal-output): the --json answer, one line the machine agent reads.
        println!(
            "{}",
            json!({ "slug": slug, "result": if had { "deleted" } else { "none" }, "bytes": bytes })
        );
    } else if had {
        crate::ui::done(&format!(
            "Deleted {slug}'s backup on this device, {:.1} GB given back. Its key stays, for any backup of it on a drive.",
            bytes as f64 / 1e9
        ));
    } else {
        crate::ui::quiet(&format!("{slug} has no backup on this device's disk."));
    }
    Ok(())
}

/// `ic sandbox backups [slug] [--json]` — the snapshots kept for this sandbox (read-only).
pub fn list(slug: Option<String>, as_json: bool) -> Result<()> {
    docker::require_daemon()?;
    let slug = resolve_slug(slug, "ic sandbox backups")?;
    let (location, _) = run_location(&slug, Who::Person)?;
    let none_yet = |location: &Location| {
        if as_json {
            // allow(terminal-output): the --json answer, an empty list.
            println!("[]");
        } else {
            crate::ui::quiet(&format!(
                "{slug} has no backups in {} yet.",
                location.spelled()
            ));
            crate::ui::later(&[("take one".to_string(), format!("ic sandbox backup {slug}"))]);
        }
    };
    // A folder says whether it is a repository; a remote one is asked (restic answers NO_REPOSITORY for none), since
    // it may hold backups this machine never stamped (another machine's, or ones taken before it was saved here).
    if let Some(why) = folder_gone(&slug, &location) {
        bail!(
            "{}",
            crate::ui::explain(
                &format!("{slug}'s backups could not be read."),
                Some(&why),
                Some("mount it, then run this again.")
            )
        );
    }
    let empty_folder = matches!(&location, Location::Folder(path) if !path.join("config").exists());
    if empty_folder || !key_path(&slug).is_file() {
        none_yet(&location);
        return Ok(());
    }
    let log = Log::create_named("backup", &format!("backups-{slug}"))?;
    let repo = Repo {
        location,
        key: key_path(&slug),
    };
    let ran = restic(
        &slug,
        &repo,
        &[],
        &format!("restic snapshots --json --host {}", quoted(&slug)),
        &log,
    )?;
    if ran.code == Some(NO_REPOSITORY) {
        none_yet(&repo.location);
        return Ok(());
    }
    if ran.code != Some(0) {
        bail!(
            "{}",
            crate::ui::explain(
                &format!("{slug}'s backups could not be read."),
                Some(&format!(
                    "restic stopped. Its log is {}.",
                    log.path.display()
                )),
                None,
            )
        );
    }
    let snapshots: Vec<Value> = serde_json::from_str(ran.stdout.trim()).unwrap_or_default();
    if as_json {
        let rows: Vec<Value> = snapshots
            .iter()
            .map(|snapshot| json!({"id": snapshot["short_id"], "time": snapshot["time"], "tags": snapshot["tags"]}))
            .collect();
        // allow(terminal-output): the --json answer, the snapshot list the desktop app and the machine agent read.
        println!("{}", Value::Array(rows));
        return Ok(());
    }
    crate::ui::report(
        &format!("intentic · {slug} backups"),
        Some(&repo.location.spelled()),
    );
    if snapshots.is_empty() {
        crate::ui::quiet("There are no snapshots yet.");
    }
    let rows: Vec<crate::ui::Item> = snapshots
        .iter()
        .map(|snapshot| {
            let tags = snapshot["tags"]
                .as_array()
                .map(|tags| {
                    tags.iter()
                        .filter_map(Value::as_str)
                        .collect::<Vec<_>>()
                        .join(", ")
                })
                .unwrap_or_default();
            crate::ui::Item::new(
                crate::ui::Tone::Ok,
                snapshot["short_id"].as_str().unwrap_or("?"),
                format!("{}  {tags}", snapshot["time"].as_str().unwrap_or("?")),
            )
        })
        .collect();
    crate::ui::items(&rows);
    crate::ui::later(&[(
        "restore one".to_string(),
        format!("ic sandbox backup-restore {slug} --snapshot <id> --to <folder>"),
    )]);
    Ok(())
}

/// `ic sandbox backup-restore <slug> --snapshot <id> (--to <folder> | --into <slug>) [--repo <where> --key-file <file>]`:
/// the backup's files into a folder on this machine to look through, or back into a sandbox's own volumes (stopped for
/// it, and started again), which is how a sandbox whose volumes were lost is brought back into a new one. The
/// repository is the one saved for `<slug>` on this machine unless `--repo` names another, and `--key-file` its
/// password file when this machine holds none for `<slug>`: a repository copied from another machine, a NAS, a bucket.
#[allow(clippy::too_many_arguments)] // one per flag of `backup-restore`, each read once
pub fn restore(
    from: String,
    snapshot: String,
    to: Option<PathBuf>,
    into: Option<String>,
    yes: bool,
    repo: Option<String>,
    key_file: Option<PathBuf>,
    create: bool,
    as_json: bool,
) -> Result<()> {
    docker::require_daemon()?;
    let from = backup_source(from, &held_here(), into.as_deref());
    let location = match &repo {
        Some(raw) => backup_repo::parse(raw)?,
        None => run_location(&from, Who::Person)?.0,
    };
    let key = match key_file {
        Some(file) => std::path::absolute(file)?,
        None => key_path(&from),
    };
    if !key.is_file() {
        bail!(
            "{}",
            crate::ui::explain(
                "Nothing was restored.",
                Some(&format!(
                    "this device holds no key for {from}'s backups ({} is not there).",
                    key.display()
                )),
                Some("add --key-file <the backup key file>"),
            )
        );
    }
    if let Location::Folder(path) = &location {
        if !path.join("config").exists() {
            bail!(
                "{}",
                crate::ui::explain(
                    "Nothing was restored.",
                    Some(&format!(
                        "there are no backups of {from} at {}.",
                        path.display()
                    )),
                    Some(if repo.is_some() {
                        "check --repo: it names the folder holding the repository's `config`"
                    } else {
                        "ic sandbox backups, or --repo <where the repository is>"
                    }),
                )
            );
        }
    }
    let repo = Repo { location, key };
    let log = Log::create_named("backup", &format!("restore-{from}"))?;
    match (to, into) {
        (Some(folder), None) => {
            std::fs::create_dir_all(&folder)?;
            // A relative folder would reach docker as a volume NAME, and the files would land somewhere nobody looks.
            let folder = std::path::absolute(&folder)?;
            let target = docker::bind_spec(&folder, "/out")?;
            let ran = restic(
                &from,
                &repo,
                &[target],
                &format!(
                    "restic restore {} --exclude {} --target /out",
                    quoted(&snapshot),
                    quoted(backup_seal::SEALED_DIR)
                ),
                &log,
            )?;
            if ran.timed_out || ran.code != Some(0) {
                bail!(
                    "{}",
                    crate::ui::explain(
                        "The restore did not finish.",
                        Some(&format!(
                            "restic stopped. Its log is {}.",
                            log.path.display()
                        )),
                        None,
                    )
                );
            }
            crate::ui::done(&format!(
                "{from}'s files from snapshot {snapshot} are in {} (src/work and src/history).",
                folder.display()
            ));
            Ok(())
        }
        (None, Some(into)) => restore_into(&from, &repo, &snapshot, &into, yes, &log),
        (None, None) if create => {
            let said = |result: &str, reason: Option<&str>| {
                if as_json {
                    let mut line = json!({ "slug": from, "result": result });
                    if let Some(reason) = reason {
                        line["reason"] = json!(reason);
                    }
                    // allow(terminal-output): the --json answer's last line, read by the machine agent.
                    println!("{line}");
                }
            };
            match restore_create(&from, &repo, &snapshot, as_json, &log) {
                Ok(label) => {
                    said("done", None);
                    if !as_json {
                        crate::ui::done(&format!(
                            "{from} is back on {label} from snapshot {snapshot}, as itself: the platform makes this computer its host."
                        ));
                    }
                    Ok(())
                }
                Err(Fail(reason)) => {
                    said("failed", Some(&reason));
                    Err(Fail(reason))
                }
            }
        }
        _ => bail!(
            "{}",
            crate::ui::explain(
                "Nothing was restored.",
                Some("the command does not say where the files go."),
                Some("add --to <folder>, or --into <sandbox>."),
            )
        ),
    }
}

/// Which sandbox's backups a restore reads: the slug as given, matched exactly and never by a sandbox's name (it names a
/// backup, perhaps another machine's, and a local sandbox that shares a name is not it), or `sandbox-<id>` for a bare
/// sandbox id when that is what this machine keeps backups of, or the sandbox restored into. Pure.
fn backup_source(given: String, held: &[String], into: Option<&str>) -> String {
    if held.contains(&given) || given.starts_with("sandbox-") {
        return given;
    }
    let prefixed = format!("sandbox-{given}");
    if held.contains(&prefixed) || into == Some(prefixed.as_str()) {
        prefixed
    } else {
        given
    }
}

/// What a snapshot says about the at-rest key it may carry, read off `carried_script`'s output. Pure.
#[derive(Debug, PartialEq)]
enum Sealed {
    /// The snapshot has no sealed key: taken before keys travelled, or of a sandbox with encryption at rest off.
    Absent,
    Present(Value),
    /// A file is there but is not a sealed key.
    Garbled,
}

/// The line `carried_script` prints for a snapshot that holds no sealed key.
const NO_SEALED_KEY: &str = "ic:no-sealed-key";

/// Whether the snapshot holds the sealed key (`restic ls`), and if so the file (`restic dump`). Any failure of either,
/// a remote repository that does not answer included, exits non-zero, so it is never mistaken for a snapshot that has
/// none. Pure.
fn carried_script(snapshot: &str) -> String {
    format!(
        "restic ls --json {snap} {dir} > /tmp/ls || exit $?; if grep -q {path} /tmp/ls; then restic dump --quiet {snap} {file}; else echo {NO_SEALED_KEY}; fi",
        snap = quoted(snapshot),
        dir = quoted(backup_seal::SEALED_DIR),
        path = quoted(&format!("\"path\":\"{}\"", backup_seal::SEALED_FILE)),
        file = quoted(backup_seal::SEALED_FILE),
    )
}

const NO_DEFINITION: &str = "ic:no-definition";

/// The restic lines that print the sealed definition a snapshot carries, or NO_DEFINITION when it carries none (one from
/// before definitions travelled, or of a sandbox that had no live container). Pure.
fn definition_script(snapshot: &str) -> String {
    format!(
        "restic ls --json {snap} {dir} > /tmp/ls || exit $?; if grep -q {path} /tmp/ls; then restic dump --quiet {snap} {file}; else echo {NO_DEFINITION}; fi",
        snap = quoted(snapshot),
        dir = quoted(backup_seal::SEALED_DIR),
        path = quoted(&format!("\"path\":\"{}\"", backup_seal::DEFINITION_FILE)),
        file = quoted(backup_seal::DEFINITION_FILE),
    )
}

/// `backup-restore --create`: the sandbox made on this computer from the definition its snapshot carries
/// (device_move/from_backup.rs), its files restored into the volumes made for it, its at-rest and backup keys placed.
/// Returns this computer's label.
fn restore_create(
    from: &str,
    repo: &Repo,
    snapshot: &str,
    as_json: bool,
    log: &Log,
) -> Result<String> {
    let phase = |word: &str| {
        if as_json {
            // allow(terminal-output): a --json progress line the machine agent passes on.
            println!("{}", json!({ "slug": from, "phase": word }));
        } else {
            crate::ui::act(&format!("{from}: {word}"));
        }
    };
    phase("opening");
    let ran = restic(from, repo, &[], &definition_script(snapshot), log)?;
    if ran.timed_out || ran.code != Some(0) {
        bail!(
            "snapshot {snapshot} of {from} could not be read. restic's log is {}.",
            log.path.display()
        );
    }
    let out = ran.stdout.trim();
    if out == NO_DEFINITION {
        bail!(
            "snapshot {snapshot} of {from} carries no definition of the sandbox (it predates them, or the sandbox had no live container then), so it cannot be made from it: set up a sandbox and restore into it with --into <sandbox>."
        );
    }
    let sealed: Value = serde_json::from_str(out).map_err(|_| {
        Fail(format!(
            "the definition in snapshot {snapshot} of {from} does not read."
        ))
    })?;
    let password = std::fs::read(&repo.key)
        .map_err(|err| Fail(format!("could not read {}: {err}", repo.key.display())))?;
    let definition = crate::sandbox::device_move::from_backup::parse(
        &backup_seal::unseal_definition(backup_seal::password_of(&password), &sealed)?,
    )?;
    if definition.plan.slug != from {
        bail!(
            "snapshot {snapshot} holds {}, not {from}; nothing was made.",
            definition.plan.slug
        );
    }
    let at_rest_key = carried_key(repo, from, snapshot, log)?.map(|carried| carried.content);
    if at_rest_key.is_none() && definition.plan.key_id.is_some() {
        crate::ui::warn(&format!(
            "snapshot {snapshot} carries no at-rest key, so {from}'s stored credentials will not open: connect them again after."
        ));
    }
    let stats = restic(
        from,
        repo,
        &[],
        &format!(
            "restic stats --json --mode restore-size {}",
            quoted(snapshot)
        ),
        log,
    )?;
    let bytes = serde_json::from_str::<Value>(stats.stdout.trim())
        .ok()
        .and_then(|stats| stats["total_size"].as_u64());
    let mut fill = |volumes: &[(String, String)]| -> Result<()> {
        let mounts: Vec<String> = volumes
            .iter()
            .map(|(name, destination)| format!("{name}:/src{destination}"))
            .collect();
        let script = format!(
            "restic restore {} --exclude {} --target / && if [ -f {STAGED_DB_SRC} ]; then rm -f /src/history/conversations.db-wal /src/history/conversations.db-shm && mv {STAGED_DB_SRC} /src/history/conversations.db; fi",
            quoted(snapshot),
            quoted(backup_seal::SEALED_DIR),
        );
        let ran = restic(from, repo, &mounts, &script, log)?;
        if ran.timed_out || ran.code != Some(0) {
            bail!(
                "the files did not restore. restic's log is {}.",
                log.path.display()
            );
        }
        Ok(())
    };
    crate::sandbox::device_move::from_backup::create(
        definition,
        bytes,
        at_rest_key,
        Some(password),
        &phase,
        &mut fill,
        log,
    )
}

/// `carried_script`'s output, as what the snapshot holds. Pure.
fn sealed_of(stdout: &str) -> Sealed {
    let stdout = stdout.trim();
    if stdout == NO_SEALED_KEY {
        return Sealed::Absent;
    }
    serde_json::from_str(stdout).map_or(Sealed::Garbled, Sealed::Present)
}

/// The at-rest key a snapshot carries (backup_seal.rs), unsealed with the repository's password. Ok(None) for a snapshot
/// from before keys travelled or of a sandbox with encryption at rest off, and, said, for one that does not open. Err
/// when the snapshot could not be read at all (a remote repository that did not answer): the restore must not go on as
/// if it carried none, which would leave the source's credentials behind without a word.
fn carried_key(
    repo: &Repo,
    from: &str,
    snapshot: &str,
    log: &Log,
) -> Result<Option<backup_seal::Carried>> {
    let ran = restic(from, repo, &[], &carried_script(snapshot), log)?;
    if ran.timed_out || ran.code != Some(0) {
        bail!(
            "{}",
            crate::ui::explain(
                "Nothing was restored.",
                Some(&format!(
                    "snapshot {snapshot} of {from} could not be read to see whether it carries its at-rest key. restic's log is {}.",
                    log.path.display()
                )),
                Some("check that the repository answers (`ic sandbox backups`), then run this again."),
            )
        );
    }
    let sealed = match sealed_of(&ran.stdout) {
        Sealed::Absent => return Ok(None),
        Sealed::Present(sealed) => sealed,
        Sealed::Garbled => {
            crate::ui::warn(&format!(
                "the at-rest key in {from}'s snapshot {snapshot} is not used: the file holding it does not read."
            ));
            return Ok(None);
        }
    };
    let password = std::fs::read(&repo.key)
        .map_err(|err| Fail(format!("could not read {}: {err}", repo.key.display())))?;
    match backup_seal::unseal(backup_seal::password_of(&password), &sealed) {
        Ok(carried) => Ok(Some(carried)),
        Err(Fail(why)) => {
            crate::ui::warn(&format!(
                "the at-rest key in {from}'s snapshot {snapshot} is not used: {why}."
            ));
            Ok(None)
        }
    }
}

/// What the sandbox's container mounts as its at-rest key, as backup_seal::plan reads it.
fn target_key(container: &str) -> TargetKey {
    if docker::mount_source(container, at_rest::KEY_MOUNT).is_none() {
        return TargetKey::None;
    }
    at_rest::mounted_key_id(container).map_or(TargetKey::Unknown, TargetKey::Known)
}

/// Recreate the sandbox where it is, on its own image, so it mounts its keys again: with `previous` as its previous
/// at-rest key when given (recreate::run_with_previous_key, the one recreate that takes one).
fn remount(slug: &str, previous: Option<&std::path::Path>) -> Result<()> {
    crate::sandbox::recreate::run_with_previous_key(
        crate::sandbox::recreate::Mode::Reshape(crate::shape::Ask::default()),
        Some(slug.to_string()),
        crate::sandbox::recreate::Preflight::Skip,
        previous,
    )
}

/// What a person is told about the credential stores before and after a restore into a sandbox. Pure.
fn credentials_sentence(plan: KeyPlan, from: &str, into: &str) -> Option<String> {
    match plan {
        KeyPlan::AsIs => None,
        KeyPlan::Exclude => Some(format!(" {from}'s stored credentials are left out: they are encrypted with {from}'s own key, which this backup does not carry, and {into} keeps its own.")),
        KeyPlan::Previous => Some(format!(" {from}'s stored credentials come too: the at-rest key this backup carries is given to {into} as its previous key, and {into} re-encrypts them under its own as it starts.")),
        KeyPlan::Mount => Some(format!(" {into}'s at-rest key comes back out of the backup, and {into} is restarted once first to mount it.")),
    }
}

fn restore_into(
    from: &str,
    repo: &Repo,
    snapshot: &str,
    into: &str,
    yes: bool,
    log: &Log,
) -> Result<()> {
    let _held = lock::hold_for_person(into)?;
    let container = container_of(into);
    if !docker::container_exists(&container) {
        bail!(
            "{}",
            crate::ui::explain(
                &format!("Nothing was restored: there is no sandbox named {into} on this device."),
                Some("a backup is restored into a sandbox's volumes, so the sandbox has to exist first."),
                Some("set one up (it may be a new one, under any name), then run this again with --into <its name>."),
            )
        );
    }
    let (Some(work), Some(history)) = (
        docker::mount_source(&container, "/work"),
        docker::mount_source(&container, "/history"),
    ) else {
        bail!(
            "{}",
            crate::ui::explain(
                "Nothing was restored.",
                Some(&format!(
                    "{into} has no workspace or history volume to restore into."
                )),
                None,
            )
        );
    };
    /* THE CREDENTIAL STORES. A snapshot holds them encrypted with the at-rest key of the sandbox it was taken of, and the
    daemon refuses to boot over stores it cannot authenticate. A snapshot that carries that key (backup_seal.rs) brings it
    back: as the same sandbox's own key, or as the target's PREVIOUS key, so its daemon re-encrypts them under its own at
    boot. One that carries none (taken before 2026-11-11, or with encryption at rest off) restores into another sandbox
    as it always did: without them. */
    let same = from == into;
    let carried = carried_key(repo, from, snapshot, log)?;
    let own = same
        .then(|| std::fs::read(at_rest::sandbox_key(into)).ok())
        .flatten()
        .and_then(|content| at_rest::key_id_of(&content));
    let plan = backup_seal::plan(
        same,
        carried.as_ref().map(|carried| carried.key_id.as_str()),
        &target_key(&container),
        own.as_deref(),
    );
    let credentials = credentials_sentence(plan, from, into);
    if !crate::ui::confirm(
        &format!("Restore {from}'s snapshot {snapshot} into {into}?"),
        &format!(
            "{into} is stopped, the files the backup holds are written over its own, and it starts again.{}",
            credentials.as_deref().unwrap_or_default()
        ),
        yes,
    )? {
        crate::ui::cancelled();
        return Ok(());
    }
    // The keys first, before any file is written: a recreate that fails leaves the sandbox as it was.
    if let Some(carried) = &carried {
        if same {
            let own_path = at_rest::sandbox_key(into);
            if at_rest::place(&own_path, &carried.content)? {
                crate::ui::note(&format!(
                    "{into}'s at-rest key is back from the backup: {}. Keep that file: without it its credentials cannot be read.",
                    own_path.display()
                ));
            }
        }
        match plan {
            KeyPlan::Previous => {
                let previous = at_rest::place_previous(into, &carried.content)?;
                crate::ui::act(&format!(
                    "Restarting {into} with the backup's at-rest key as its previous key"
                ));
                remount(into, Some(&previous))?;
            }
            KeyPlan::Mount => {
                crate::ui::act(&format!("Restarting {into} with its at-rest key"));
                remount(into, None)?;
            }
            KeyPlan::AsIs | KeyPlan::Exclude => {}
        }
    }
    crate::ui::act(&format!(
        "Restoring {from}'s snapshot {snapshot} into {into}"
    ));
    halted(&container, into)?;
    let mounts = vec![
        format!("{work}:/src/work"),
        format!("{history}:/src/history"),
    ];
    let mut exclude = format!(" --exclude {}", quoted(backup_seal::SEALED_DIR));
    if plan == KeyPlan::Exclude {
        exclude.push_str(&format!(" --exclude {}", quoted(AUTH_SRC)));
    }
    // The consistent database copy the backup holds becomes the database, and a log from another moment goes.
    let script = format!(
        "restic restore {}{exclude} --target / && if [ -f {STAGED_DB_SRC} ]; then rm -f /src/history/conversations.db-wal /src/history/conversations.db-shm && mv {STAGED_DB_SRC} /src/history/conversations.db; fi",
        quoted(snapshot),
    );
    let ran = restic(from, repo, &mounts, &script, log);
    // Started again whatever became of the files, and only then judged.
    let up = docker::ok(&["start", &container]);
    let ran = ran?;
    if ran.timed_out || ran.code != Some(0) {
        let how = if up {
            format!("{into} was started again as it was left.")
        } else {
            format!("{into} did not start again: start it with ic sandbox start {into}.")
        };
        bail!(
            "{}",
            crate::ui::explain(
                &format!("The restore into {into} did not finish."),
                Some(&format!("{how} restic's log is {}.", log.path.display())),
                None,
            )
        );
    }
    if !up {
        bail!(
            "{}",
            crate::ui::explain(
                &format!("{from}'s snapshot {snapshot} is restored into {into}, but it did not start again."),
                Some("docker would not start its container."),
                Some(&format!("ic sandbox start {into}")),
            )
        );
    }
    crate::ui::done(&format!(
        "{from}'s snapshot {snapshot} is restored into {into}, which is starting again.{}",
        credentials.as_deref().unwrap_or_default()
    ));
    Ok(())
}

/// Stops the sandbox, and fails when it still runs: files written under a running daemon, its database among them, would
/// leave neither what it had nor what the backup holds.
fn halted(container: &str, into: &str) -> Result<()> {
    if docker::ok(&["stop", container])
        || docker::inspect(container, "{{.State.Running}}").as_deref() == Some("false")
    {
        return Ok(());
    }
    bail!(
        "{}",
        crate::ui::explain(
            &format!("Nothing was restored: {into} could not be stopped."),
            Some("its files cannot be replaced while it is writing them."),
            Some(&format!(
                "stop it with ic sandbox stop {into}, then run this again."
            )),
        )
    )
}

/// Where the staged database copy sits in a restored tree.
const STAGED_DB_SRC: &str = "/src/history/.ic/backup/conversations.db";

/// The daemon's auth root under /work as a restored tree holds it (authRootOf, _sandbox/sandbox/src/state-paths.ts):
/// where the stores encrypted with the sandbox's own at-rest key are.
const AUTH_SRC: &str = "/src/work/.intentic/secrets/auth";

#[cfg(test)]
mod run_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_full_backup_covers_both_volumes_and_leaves_out_what_regrows() {
        let script = backup_script("abc", true, "daily", None, false);
        assert!(
            script.ends_with(" /src/work /src/history /src/ic"),
            "{script}"
        );
        assert!(
            script.contains("--host 'abc' --tag intentic --tag 'daily'"),
            "{script}"
        );
        assert!(script.contains("--exclude 'node_modules'"), "{script}");
        assert!(
            script.contains("--exclude '/src/history/engines'"),
            "{script}"
        );
        assert!(script.contains("--exclude-caches"), "{script}");
        // The live database is replaced by its consistent copy, which the backup keeps.
        assert!(
            script.contains("--exclude '/src/history/conversations.db-wal'"),
            "{script}"
        );
        assert!(!script.contains("/src/history/.ic/backup'"), "{script}");
        // The worktrees (agents' unfinished work) and the repositories' history are in a full backup.
        assert!(
            !script.contains("'/src/history/worktrees'") && !script.contains("'/src/history/gits'"),
            "{script}"
        );
        // The backup never makes a repository: open_repository decides that first, and only where restic says there
        // is none (backup_target.rs).
        assert!(
            script.starts_with("mkdir -p /src/ic && restic backup "),
            "{script}"
        );
        assert!(
            !script.contains("init") && !script.contains("cat config"),
            "{script}"
        );
    }

    /* THE BUG THIS GUARDS (2026-12-07): a missing folder repository was made, by ic or by docker's bind, on whatever
    disk held its path: an unmounted share's empty mount point. */
    #[test]
    fn a_missing_folder_repository_stops_a_run_before_docker_is_asked_and_says_so_in_one_line() {
        let dir = tempfile::tempdir().unwrap();
        let log_path = dir.path().join("backup-test.log");
        std::fs::write(&log_path, "").unwrap();
        let log = Log::append(&log_path).unwrap();
        let gone = dir.path().join("nas").join("work");
        let repo = Repo {
            location: Location::Folder(gone.clone()),
            key: dir.path().join("key"),
        };
        let Err(Fail(said)) = restic("work", &repo, &[], "restic snapshots", &log) else {
            panic!("a missing folder ran restic");
        };
        assert!(!gone.exists(), "nothing made it");
        assert!(!said.contains('\n'), "{said}");
        assert!(
            said.starts_with("Nothing was backed up: work's backup repository"),
            "{said}"
        );
        assert!(
            said.contains("is not there") && said.contains("--repo <where>"),
            "{said}"
        );
    }

    #[test]
    fn the_sealed_at_rest_key_rides_in_the_same_snapshot_only_when_there_is_one() {
        let sealed = r#"{"v":1,"keyId":"0123456789abcdef","nonce":"00","ciphertext":"11"}"#;
        let script = backup_script("abc", false, "daily", Some(sealed), false);
        assert!(
            script.contains(&format!(
                "mkdir -p /src/ic && printf '%s' {} > /src/ic/at-rest-key.sealed.json && restic backup",
                quoted(sealed)
            )),
            "{script}"
        );
        assert!(
            script.ends_with(" /src/work /src/history /src/ic"),
            "{script}"
        );
        let off = backup_script("abc", false, "daily", None, false);
        assert!(!off.contains("at-rest-key"), "{off}");
    }

    /* THE COST THIS GUARDS (2026-12-15): /src/ic was in a snapshot only when a key or a definition rode in it, so the
    paths changed with them; restic then found no parent and read the whole sandbox again, and `forget` kept the two
    path sets as two series. */
    #[test]
    fn every_snapshot_has_the_same_paths_whether_or_not_anything_is_sealed() {
        let sealed = r#"{"v":1}"#;
        let with = backup_script("abc", false, "daily", Some(sealed), false);
        let without = backup_script("abc", false, "daily", None, false);
        let paths = |script: &str| script.rsplit("--exclude").next().unwrap().to_string();
        assert_eq!(paths(&with), paths(&without));
    }

    #[test]
    fn caches_clones_of_other_projects_and_base_checkouts_stay_out_of_every_backup() {
        let script = backup_script("abc", false, "daily", None, false);
        for gone in [
            "/src/history/cache",
            "/src/history/bases",
            "/src/work/refs",
            "/src/work/.intentic/local/browser/**/*Cache",
            "/src/work/.intentic/local/browser/**/CacheStorage",
        ] {
            assert!(
                script.contains(&format!("--exclude '{gone}'")),
                "{gone}: {script}"
            );
        }
        // The trash is kept: what was set aside there (a clone's unpushed commits) was backed up where it stood before.
        assert!(!script.contains("'/src/history/trash'"), "{script}");
    }

    /* THE COST THIS GUARDS (2026-12-15): three dailies, a week of them, a month of weeklies and three pre-update ones
    were kept of every sandbox, on owners' own 256 GB drives. */
    #[test]
    fn a_repository_keeps_the_newest_snapshot_alone_whatever_paths_the_older_ones_carried() {
        let script = forget_script("abc", false);
        assert_eq!(
            script,
            "restic forget --host 'abc' --group-by host --keep-last 1 >/dev/null && restic prune >/dev/null"
        );
        assert!(!script.contains("--path"), "{script}");
        assert!(
            forget_script("abc", true)
                .ends_with("&& restic prune --max-unused unlimited >/dev/null"),
            "a disk near its floor is only deleted from"
        );
    }

    #[test]
    fn a_restore_says_what_becomes_of_the_credentials() {
        assert_eq!(credentials_sentence(KeyPlan::AsIs, "a", "a"), None);
        let excluded = credentials_sentence(KeyPlan::Exclude, "a", "b").unwrap();
        assert!(excluded.contains("left out"), "{excluded}");
        let rotated = credentials_sentence(KeyPlan::Previous, "a", "b").unwrap();
        assert!(
            rotated.contains("previous key") && rotated.contains("re-encrypts"),
            "{rotated}"
        );
        assert!(credentials_sentence(KeyPlan::Mount, "a", "a")
            .unwrap()
            .contains("restarted once"));
    }

    #[test]
    fn a_background_backup_waits_for_a_day_disk_and_any_swap() {
        let day = 24 * 60 * 60 * 1000;
        assert_eq!(auto_skip(None, day, false, false, None), None);
        assert_eq!(auto_skip(Some(0), day, false, false, None), None);
        assert!(auto_skip(Some(day / 2), day, false, false, None).is_some());
        assert!(auto_skip(None, day, true, false, None).is_some());
        assert!(auto_skip(None, day, false, true, None).is_some());
    }

    #[test]
    fn a_stopped_sandbox_is_backed_up_once_after_it_ran_and_then_left_alone() {
        let day = 24 * 60 * 60 * 1000;
        let now = 10 * day;
        // Never backed up: stopped or not, it goes now.
        assert_eq!(auto_skip(None, now, false, false, Some(now - day)), None);
        // It ran after its last backup and has stopped since: one more.
        assert_eq!(
            auto_skip(Some(now - 2 * day), now, false, false, Some(now - day)),
            None
        );
        // Within the day, the daily rule still holds.
        assert!(auto_skip(Some(now - 3_600_000), now, false, false, Some(now - 60_000)).is_some());
        // Backed up after it stopped: nothing changed, however long ago that was.
        assert!(auto_skip(Some(now - 5 * day), now, false, false, Some(now - 6 * day)).is_some());
    }

    #[test]
    fn the_snapshot_is_read_off_restics_summary() {
        let out = "{\"message_type\":\"status\"}\n{\"message_type\":\"summary\",\"snapshot_id\":\"1234abcd5678\"}";
        assert_eq!(snapshot_of(out).as_deref(), Some("1234abcd"));
        assert_eq!(snapshot_of("not json"), None);
    }

    #[test]
    fn each_side_has_a_backup_worker_of_its_own() {
        let arch = worker_name("sandbox-abc", &Side::new("linux", Some("Arch Linux")));
        assert_eq!(arch, "intentic-backup-sandbox-abc-linux-arch-linux");
        let windows = worker_name("sandbox-abc", &Side::new("windows", Some("windows")));
        assert_eq!(windows, "intentic-backup-sandbox-abc-windows");
        assert_ne!(arch, windows);
        assert_ne!(
            arch,
            worker_name("sandbox-abc", &Side::new("linux", Some("ubuntu")))
        );
    }

    #[test]
    fn the_last_backup_is_said_on_the_volume_with_its_side() {
        let body = backup_body(&Side::new("linux", Some("arch")), "1234abcd");
        let written: Value =
            serde_json::from_str(&inside::stamp(&body.to_string(), 9)).expect("JSON");
        assert_eq!(written["snapshot"], "1234abcd");
        assert_eq!(written["scope"], "full");
        assert_eq!(
            backup_of(&written),
            Some((Side::new("linux", Some("arch")), 9))
        );
        assert_eq!(backup_of(&json!({ "at": 9 })), None);
    }

    #[test]
    fn a_value_reaches_the_shell_as_one_word() {
        assert_eq!(quoted("a b"), "'a b'");
        assert_eq!(quoted("it's"), "'it'\\''s'");
    }

    #[test]
    fn an_unattended_run_lacking_a_remote_repositorys_credentials_backs_up_here_and_says_so() {
        let local = PathBuf::from("/home/me/.intentic/backups/abc/repo");
        let remote = Location::Remote("s3:host/bucket/abc".to_string());
        let lacking = vec!["AWS_SECRET_ACCESS_KEY".to_string()];
        // Nothing saved: this machine's disk, nothing to say.
        let (location, why) =
            location_for_run("abc", None, &lacking, local.clone(), Who::Unattended).unwrap();
        assert_eq!((location, why), (Location::Folder(local.clone()), None));
        // Saved, and everything it needs is here: the saved one.
        let (location, why) = location_for_run(
            "abc",
            Some(remote.clone()),
            &[],
            local.clone(),
            Who::Unattended,
        )
        .unwrap();
        assert_eq!((location, why), (remote.clone(), None));
        // Saved, a credential missing, nobody there: this disk, and why.
        let (location, why) = location_for_run(
            "abc",
            Some(remote.clone()),
            &lacking,
            local.clone(),
            Who::Unattended,
        )
        .unwrap();
        assert_eq!(location, Location::Folder(local.clone()));
        let why = why.expect("a fallback is said");
        assert!(
            why.contains("s3:host/bucket/abc")
                && why.contains("AWS_SECRET_ACCESS_KEY")
                && why.contains("this machine's disk"),
            "{why}"
        );
        // A person is stopped, and told which.
        let Err(Fail(stop)) = location_for_run("abc", Some(remote), &lacking, local, Who::Person)
        else {
            panic!("a person's run went on without its credentials")
        };
        assert!(
            stop.contains("AWS_SECRET_ACCESS_KEY") && stop.contains("--repo default"),
            "{stop}"
        );
    }

    #[test]
    fn the_last_full_backup_counts_only_for_the_repository_it_went_into() {
        let local = PathBuf::from("/home/me/.intentic/backups/abc/repo");
        let here = Location::Folder(local.clone());
        let old = Location::Remote("s3:host/old".to_string());
        let new = Location::Remote("s3:host/new".to_string());
        let body = last_full_body(42, &old);
        assert_eq!(last_full_into(&body, &old, &local), Some(42));
        assert_eq!(
            last_full_into(&body, &new, &local),
            None,
            "a new repository has no backups yet"
        );
        assert_eq!(last_full_into(&body, &here, &local), None);
        assert_eq!(last_full_any(&body), Some(42));
        // An older ic's bare stamp is this machine's disk.
        assert_eq!(last_full_into("41\n", &here, &local), Some(41));
        assert_eq!(last_full_into("41", &old, &local), None);
        assert_eq!(last_full_any("41\n"), Some(41));
        assert_eq!(last_full_into("garbage", &here, &local), None);
    }

    #[test]
    fn a_restore_source_is_matched_exactly_never_by_a_sandboxs_name() {
        let held = vec!["sandbox-0123456789ab".to_string(), "work".to_string()];
        assert_eq!(backup_source("work".to_string(), &held, None), "work");
        assert_eq!(
            backup_source("0123456789ab".to_string(), &held, None),
            "sandbox-0123456789ab"
        );
        assert_eq!(
            backup_source(
                "ba9876543210".to_string(),
                &[],
                Some("sandbox-ba9876543210")
            ),
            "sandbox-ba9876543210"
        );
        // Another machine's backup this one holds nothing of stays as typed.
        assert_eq!(
            backup_source("Translations".to_string(), &held, Some("local")),
            "Translations"
        );
        assert_eq!(
            backup_source("sandbox-x".to_string(), &[], None),
            "sandbox-x"
        );
    }

    #[test]
    fn a_snapshot_without_a_sealed_key_is_told_apart_from_one_that_could_not_be_read() {
        let script = carried_script("abc123");
        // A failure to list the snapshot exits with restic's own code, never as "no key".
        assert!(
            script.starts_with("restic ls --json 'abc123' '/src/ic' > /tmp/ls || exit $?; "),
            "{script}"
        );
        assert!(
            script.contains("restic dump --quiet 'abc123' '/src/ic/at-rest-key.sealed.json'"),
            "{script}"
        );
        assert!(
            !script.contains("|| true") && !script.contains("2>/dev/null"),
            "{script}"
        );
        assert_eq!(sealed_of("ic:no-sealed-key\n"), Sealed::Absent);
        assert_eq!(
            sealed_of(r#"{"v":1,"keyId":"k"}"#),
            Sealed::Present(json!({"v": 1, "keyId": "k"}))
        );
        assert_eq!(sealed_of(""), Sealed::Garbled);
    }

    #[test]
    fn a_key_is_sixty_four_hex_characters_and_never_the_same_twice() {
        let (first, second) = (random_hex().unwrap(), random_hex().unwrap());
        assert_eq!(first.len(), 64);
        assert!(first.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(first, second);
    }
}
