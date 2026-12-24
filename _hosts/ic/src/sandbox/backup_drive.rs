use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use crate::docker;
use crate::logfile::Log;
use crate::sandbox::backup::{self, Repo, Taken};
use crate::sandbox::backup_repo::Location;
use crate::sandbox::lock::{self, Wait};
use crate::sandbox::side::{self, Unattended};
use crate::sandbox::{container_of, now_ms, parked_of, resolve_slug};
use crate::util::{bail, visible, Fail, Result};

/* BACKUPS ONTO A DRIVE (2026-12-15).

The daily backup goes into the repository a sandbox keeps (backup_repo.rs), by default this machine's own disk: the very
disk an OS reinstall or a dead drive takes with it. `ic sandbox backup --to <folder>` is the copy that leaves: one run,
into `<folder>/intentic-backups/<slug>/repo`, a restic repository opened with the sandbox's usual backup key, beside an
index `sandbox.json` that says whose it is without the key (`ic sandbox backups-in <folder>` reads them, on a fresh
machine too). It never becomes the daily target and never moves the daily marker (backup_target.rs records nothing of
it): the next daily run goes where it went before. The folder must exist; what is under it ic makes, since a folder that
exists is a drive that is mounted.

With `--all` every sandbox this side keeps goes, running or stopped, one after another, a failure of one not stopping the
rest. Each snapshot carries the at-rest key and the sandbox's definition sealed inside (backup_seal.rs), so the drive
and the recovery kit (backup_kit.rs) are the whole of what bringing them back needs: `backup-restore <slug> --repo
<folder>/intentic-backups/<slug>/repo --create`. */

pub const DRIVE_DIR: &str = "intentic-backups";
pub const INDEX_FORMAT: &str = "intentic-backup-index/1";
const INDEX_FILE: &str = "sandbox.json";

pub fn drive_dir(folder: &Path, slug: &str) -> PathBuf {
    folder.join(DRIVE_DIR).join(slug)
}

pub fn drive_repo(folder: &Path, slug: &str) -> PathBuf {
    drive_dir(folder, slug).join("repo")
}

/// Who a drive backup is of, as its index says it: never a secret.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Identity {
    pub name: Option<String>,
    pub platform_id: Option<String>,
    pub sandbox_id: Option<String>,
}

/// The index beside a drive backup. Pure.
pub fn index_body(
    slug: &str,
    who: &Identity,
    side: &str,
    at: u64,
    snapshot: &str,
    bytes: Option<u64>,
) -> Value {
    json!({
        "format": INDEX_FORMAT,
        "slug": slug,
        "name": who.name,
        "platformId": who.platform_id,
        "sandboxId": who.sandbox_id,
        "side": side,
        "icVersion": crate::VERSION,
        "at": at,
        "snapshot": snapshot,
        "bytes": bytes,
    })
}

/// The progress line a restic status line becomes, None for one that says nothing new. Pure.
pub fn progress_line(slug: &str, status: &Value) -> Value {
    json!({
        "slug": slug,
        "phase": "backing-up",
        "percent": status["percent_done"].as_f64(),
        "bytesDone": status["bytes_done"].as_u64(),
        "bytesTotal": status["total_bytes"].as_u64(),
    })
}

/// The sandboxes `--all` takes: every one listed here, never a runner (its /work mirrors its parent's git) nor one
/// another side of this computer keeps while it looks after it. Pure over what it is given.
pub fn all_targets(listed: &[String], theirs: &dyn Fn(&str) -> bool) -> Vec<String> {
    let mut slugs: Vec<String> = Vec::new();
    for slug in listed {
        if !slug.starts_with("runner-") && !theirs(slug) && !slugs.contains(slug) {
            slugs.push(slug.clone());
        }
    }
    slugs
}

fn identity_of(slug: &str) -> Identity {
    let name = crate::sandbox::loopback::display_names(&[slug.to_string()])
        .into_iter()
        .next()
        .and_then(|(_, name)| name);
    let found = [container_of(slug), parked_of(slug)]
        .into_iter()
        .find_map(|container| {
            let inspected: Value =
                serde_json::from_str(&docker::inspect(&container, "{{json .}}")?).ok()?;
            Some((container, inspected))
        });
    let (platform_id, sandbox_id) = match &found {
        Some((container, inspected)) => (
            crate::sandbox::loopback::platform_id(container, Some(inspected)),
            crate::sandbox::loopback::addressing(inspected).0,
        ),
        None => (None, None),
    };
    Identity {
        name,
        platform_id,
        sandbox_id,
    }
}

/// `ic sandbox backup [<slug> | --all] --to <folder> [--json]`.
pub fn run_to(slug: Option<String>, all: bool, folder: PathBuf, as_json: bool) -> Result<()> {
    docker::require_daemon()?;
    let folder = std::path::absolute(&folder)?;
    if !folder.is_dir() {
        bail!(
            "{}",
            crate::ui::explain(
                &format!("Nothing was backed up: {} does not exist.", folder.display()),
                Some("ic never makes the folder a drive backup goes into: one that is missing is a drive that is not mounted."),
                Some("plug the drive in, then run this again."),
            )
        );
    }
    let slugs = if all {
        let listed: Vec<String> = crate::sandbox::listing::seen()?
            .into_iter()
            .map(|seen| seen.slug)
            .collect();
        all_targets(&listed, &|slug| {
            matches!(side::unattended(slug), Unattended::Theirs(_))
        })
    } else {
        vec![resolve_slug(slug, "ic sandbox backup")?]
    };
    let (mut ok, mut failed) = (0u32, 0u32);
    for slug in &slugs {
        let said = match one(slug, &folder, as_json) {
            Ok(taken) => {
                ok += 1;
                let repo = drive_repo(&folder, slug);
                if !as_json {
                    crate::ui::done(&format!(
                        "Backed up {slug} (snapshot {}) to {}.",
                        taken.snapshot,
                        repo.display()
                    ));
                }
                json!({ "slug": slug, "result": "done", "snapshot": taken.snapshot, "repo": repo.to_string_lossy() })
            }
            Err(Fail(reason)) if reason == BUSY => {
                if !as_json {
                    crate::ui::quiet(&format!("No backup of {slug} this time: {reason}."));
                }
                json!({ "slug": slug, "result": "skipped", "reason": reason })
            }
            Err(Fail(reason)) => {
                failed += 1;
                if !as_json {
                    crate::ui::warn(&format!("{slug} was not backed up: {reason}"));
                }
                json!({ "slug": slug, "result": "failed", "reason": reason })
            }
        };
        if as_json {
            // allow(terminal-output): the --json answer, a line per sandbox the machine agent passes on.
            println!("{said}");
        }
    }
    if all && as_json {
        // allow(terminal-output): the --json answer's last line.
        println!("{}", json!({ "done": true, "ok": ok, "failed": failed }));
    }
    if !all && failed > 0 {
        bail!("the backup did not finish.");
    }
    Ok(())
}

const BUSY: &str = "another ic run is working on it";

/// The folder a sandbox's repository is in on the drive, made. restic writes there as root and then hands every file in
/// it to this user, so none of the folders ic makes under the one it was given may be a link that leads elsewhere: what
/// is on a drive or a share may have been put there by somebody else.
fn made_on(folder: &Path, slug: &str) -> Result<PathBuf> {
    let mut at = folder.to_path_buf();
    for name in [DRIVE_DIR, slug, "repo"] {
        at = at.join(name);
        if std::fs::symlink_metadata(&at)
            .is_err_and(|err| err.kind() == std::io::ErrorKind::NotFound)
        {
            std::fs::create_dir(&at).map_err(|err| Fail(format!("{}: {err}", at.display())))?;
        }
        if !std::fs::symlink_metadata(&at).is_ok_and(|meta| meta.is_dir()) {
            bail!(
                "{} is not a folder of its own (it is a link or a file), so ic does not write a backup there. Take it away, or back up into another folder.",
                at.display()
            );
        }
    }
    Ok(at)
}

/// More than an index ever is. A drive is somebody else's to fill.
const INDEX_MOST: u64 = 64 * 1024;

/// An index on a drive; None for what is not a file of ic's own size and kind there (a link, a pipe).
fn index_at(path: &Path) -> Option<Value> {
    use std::io::Read;
    let plain = std::fs::symlink_metadata(path).ok()?;
    if !plain.is_file() || plain.len() > INDEX_MOST {
        return None;
    }
    let mut text = Vec::new();
    let file = std::fs::File::open(path).ok()?;
    file.take(INDEX_MOST).read_to_end(&mut text).ok()?;
    serde_json::from_slice(&text).ok()
}

fn one(slug: &str, folder: &Path, as_json: bool) -> Result<Taken> {
    let Some(_held) = lock::hold(slug, Wait::Skip)? else {
        bail!("{BUSY}");
    };
    let dir = made_on(folder, slug)?;
    let log = Log::create_named("backup", &format!("drive-{slug}"))?;
    let repo = Repo {
        location: Location::Folder(dir.clone()),
        key: backup::ensure_key(slug)?,
    };
    backup::open_one_off(slug, &repo, &log)?;
    let mut last_said = 0u64;
    let mut progress = |status: &Value| {
        if as_json && now_ms().saturating_sub(last_said) >= 2_000 {
            last_said = now_ms();
            // allow(terminal-output): a --json progress line.
            println!("{}", progress_line(slug, status));
        }
    };
    let taken = backup::take_into(slug, "drive", &repo, &log, Some(&mut progress))?;
    let at = now_ms();
    let index = index_body(
        slug,
        &identity_of(slug),
        &side::here().wire(),
        at,
        &taken.snapshot,
        taken.bytes,
    );
    crate::util::write_whole(
        &drive_dir(folder, slug).join(INDEX_FILE),
        format!("{index:#}\n").as_bytes(),
        0o644,
    )?;
    let _ = std::fs::create_dir_all(backup::backups_dir(slug));
    let _ = std::fs::write(
        backup::last_drive_path(slug),
        json!({ "at": at, "repo": dir.to_string_lossy(), "snapshot": taken.snapshot }).to_string(),
    );
    // Last, so whatever stopped before it left the older one there too.
    backup::forget_old(slug, &repo, &log);
    Ok(taken)
}

/// What an index says, with whether this machine holds the key that opens it and a sandbox of that slug. Pure over what
/// it is given; None for a file that is not an index.
pub fn found_row(index: &Value, key_here: bool, sandbox_here: bool) -> Option<Value> {
    index_slug(index)?;
    let mut row = index.clone();
    row["keyHere"] = json!(key_here);
    row["sandboxHere"] = json!(sandbox_here);
    Some(row)
}

/// Whose index it is. It becomes a file's name and a container's, so nothing else than a slug is taken. Pure.
fn index_slug(index: &Value) -> Option<&str> {
    index["slug"]
        .as_str()
        .filter(|slug| index["format"] == INDEX_FORMAT && crate::sandbox::is_slug(slug))
}

/// `ic sandbox backups-in <folder> [--json]`: the drive backups a folder holds. Read-only, no key needed.
pub fn list_in(folder: PathBuf, as_json: bool) -> Result<()> {
    let root = folder.join(DRIVE_DIR);
    let mut rows: Vec<Value> = Vec::new();
    if let Ok(entries) = std::fs::read_dir(&root) {
        for entry in entries.flatten() {
            let Some(index) = index_at(&entry.path().join(INDEX_FILE)) else {
                continue;
            };
            let Some(slug) = index_slug(&index) else {
                continue;
            };
            let sandbox_here = docker::container_exists(&container_of(slug))
                || docker::container_exists(&parked_of(slug));
            if let Some(row) = found_row(&index, backup::key_path(slug).is_file(), sandbox_here) {
                rows.push(row);
            }
        }
    }
    rows.sort_by(|a, b| a["slug"].as_str().cmp(&b["slug"].as_str()));
    if as_json {
        for row in &rows {
            // allow(terminal-output): the --json answer, one line per backup found.
            println!("{row}");
        }
        return Ok(());
    }
    if rows.is_empty() {
        crate::ui::quiet(&format!("{} holds no sandbox backups.", folder.display()));
        return Ok(());
    }
    crate::ui::report(
        "intentic · backups on a drive",
        Some(&root.to_string_lossy()),
    );
    let items: Vec<crate::ui::Item> = rows
        .iter()
        .map(|row| {
            let slug = row["slug"].as_str().unwrap_or("?");
            let name = row["name"].as_str().unwrap_or(slug);
            let key = if row["keyHere"] == true {
                "key here"
            } else {
                "needs its key (open the recovery kit)"
            };
            crate::ui::Item::new(
                crate::ui::Tone::Ok,
                visible(name),
                format!(
                    "{slug} · snapshot {} · {key}",
                    visible(row["snapshot"].as_str().unwrap_or("?"))
                ),
            )
        })
        .collect();
    crate::ui::items(&items);
    crate::ui::later(&[(
        "bring one back".to_string(),
        format!(
            "ic sandbox backup-restore <slug> --snapshot latest --repo {}/<slug>/repo --create",
            root.display()
        ),
    )]);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_index_is_read_only_when_it_is_a_file_of_its_size() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("sandbox.json");
        std::fs::write(&file, "{\"slug\":\"a\"}").unwrap();
        assert_eq!(index_at(&file).unwrap()["slug"], "a");
        std::fs::write(&file, format!("{{}}{}", " ".repeat(INDEX_MOST as usize))).unwrap();
        assert!(index_at(&file).is_none());
        assert!(index_at(dir.path()).is_none());
    }

    #[test]
    fn a_drive_backup_lives_under_its_own_folder_on_the_drive() {
        let folder = Path::new("/mnt/usb");
        assert_eq!(
            drive_repo(folder, "sandbox-abc"),
            PathBuf::from("/mnt/usb/intentic-backups/sandbox-abc/repo")
        );
    }

    #[test]
    fn the_index_says_whose_backup_it_is_and_no_secret() {
        let who = Identity {
            name: Some("Work".into()),
            platform_id: Some("cm1".into()),
            sandbox_id: None,
        };
        let index = index_body(
            "sandbox-abc",
            &who,
            "wsl:archlinux",
            42,
            "1a2b3c4d",
            Some(10),
        );
        assert_eq!(index["format"], INDEX_FORMAT);
        assert_eq!(index["name"], "Work");
        assert_eq!(index["sandboxId"], Value::Null);
        assert_eq!(index["snapshot"], "1a2b3c4d");
        let keys: Vec<&String> = index.as_object().unwrap().keys().collect();
        assert!(keys.iter().all(|key| !key.to_lowercase().contains("key")));
    }

    #[test]
    fn a_found_backup_says_whether_its_key_and_sandbox_are_here() {
        let index = index_body("s", &Identity::default(), "linux", 1, "x", None);
        let row = found_row(&index, true, false).unwrap();
        assert_eq!(
            (row["keyHere"].clone(), row["sandboxHere"].clone()),
            (json!(true), json!(false))
        );
        assert!(found_row(&json!({ "format": "other", "slug": "s" }), true, true).is_none());
        for slug in ["", "../../x", "/etc"] {
            assert!(
                found_row(&json!({ "format": INDEX_FORMAT, "slug": slug }), true, true).is_none()
            );
        }
    }

    #[test]
    fn all_takes_every_sandbox_but_runners_and_another_sides_once_each() {
        let listed = ["a", "runner-x", "b", "a", "theirs"].map(String::from);
        assert_eq!(
            all_targets(&listed, &|slug| slug == "theirs"),
            vec!["a".to_string(), "b".to_string()]
        );
    }

    #[test]
    fn progress_reads_restics_status_line() {
        let line = progress_line(
            "s",
            &json!({ "message_type": "status", "percent_done": 0.5, "bytes_done": 5, "total_bytes": 10 }),
        );
        assert_eq!(
            line,
            json!({ "slug": "s", "phase": "backing-up", "percent": 0.5, "bytesDone": 5, "bytesTotal": 10 })
        );
    }
}
