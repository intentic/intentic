use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::sandbox::backup_repo::Location;
use crate::util::{Fail, Result};

/* WHETHER A BACKUP REPOSITORY IS STILL THE ONE IT WAS (2026-12-07).

A folder repository may sit on a disk that is not always there: a NAS share, a USB drive. While that disk is not
mounted, its path is an empty folder on this machine's own disk (the mount point), or nothing at all. ic used to make
the folder when it was missing and run `restic init` whenever `restic cat config` failed for any reason. So a backup
into an unmounted share quietly started a new repository on the local disk, inside the mount point, and said it had
backed up. Now:

- ic makes no folder but its own default one (`~/.intentic/backups/<slug>/repo`, backup.rs). A folder named with
  `--repo` has to exist already. It is where another disk is mounted, so a missing one means that disk is not there.
- `restic init` runs only when restic says there is no repository there (exit 10, restic 0.17 and later; backup.rs
  pins 0.19), and only for a repository never backed up into before. Any other failure (a wrong password, a lock, a
  share that does not answer) stops the run without touching anything.
- The first backup into a repository records what it is (`target.json` beside `repo.json`): restic's repository id,
  and for a folder the filesystem holding it (its block device's UUID, or a network share's source). A later run that
  finds no repository there, another repository, or the folder on another filesystem stops and says so. It does not
  write anywhere else. A repository from before these records counts as backed up into when its `last-full-backup`
  stamp names it, and is recorded at its next backup. */

/// What a repository was when ic first backed up into it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Identity {
    /// The repository as repo.json spells it: a record holds for that repository only.
    pub repo: String,
    /// restic's own id for it (`restic cat config`).
    pub repository_id: String,
    /// The filesystem the folder is on (`uuid:<UUID>`, `nfs4:nas:/backups`), None for a remote repository or where
    /// this machine cannot tell.
    #[serde(default)]
    pub filesystem: Option<String>,
}

fn file_in(home: &Path, slug: &str) -> PathBuf {
    home.join("backups").join(slug).join("target.json")
}

/// What was recorded for `location`; None when nothing was, or the record is another repository's.
pub fn recorded_in(home: &Path, slug: &str, location: &Location) -> Option<Identity> {
    let text = std::fs::read_to_string(file_in(home, slug)).ok()?;
    serde_json::from_str::<Identity>(&text)
        .ok()
        .filter(|identity| identity.repo == location.spelled())
}

pub fn record_in(home: &Path, slug: &str, identity: &Identity) -> Result<()> {
    let path = file_in(home, slug);
    std::fs::create_dir_all(path.parent().expect("target.json has a parent"))?;
    let body = serde_json::to_string(identity)?;
    std::fs::write(&path, format!("{body}\n"))
        .map_err(|err| Fail(format!("could not write {}: {err}", path.display())))
}

/// Why a folder repository cannot be backed up into as it stands, if it cannot: it is missing and is not ic's own
/// default folder (which ic makes), or it is on another filesystem than the one recorded for it. A filesystem this
/// machine cannot tell passes here, and the repository id decides. Pure.
pub fn folder_problem(
    path: &Path,
    exists: bool,
    ours: bool,
    known: Option<&Identity>,
    filesystem: Option<&str>,
) -> Option<String> {
    if !exists {
        return (!ours).then(|| {
            format!(
                "{} is not there, so the drive or share it is on is not mounted (ic never makes that folder: on this \
                 machine's own disk it would be the wrong place)",
                path.display()
            )
        });
    }
    let recorded = known.and_then(|identity| identity.filesystem.as_deref());
    match (recorded, filesystem) {
        (Some(recorded), Some(now)) if recorded != now => Some(format!(
            "{} is on another filesystem ({now}) than the repository was ({recorded}), so the drive or share it was \
             on is not mounted there",
            path.display()
        )),
        _ => None,
    }
}

/// restic's exit code for "there is no repository there" (restic 0.17 and later).
pub const NO_REPOSITORY: i32 = 10;

/// What `restic cat config` answered.
#[derive(Debug, PartialEq, Eq)]
pub enum Config {
    /// A repository, by its id.
    Found(String),
    /// restic said there is no repository there.
    Missing,
    /// Anything else: a wrong password, a lock, a share or a server that did not answer, a time-out.
    Failed,
}

/// `restic cat config`'s exit code (None for one stopped at its deadline) and output, read. Pure.
pub fn config_of(code: Option<i32>, stdout: &str) -> Config {
    match code {
        Some(0) => serde_json::from_str::<Value>(stdout.trim())
            .ok()
            .and_then(|config| config["id"].as_str().map(str::to_string))
            .filter(|id| !id.is_empty())
            .map_or(Config::Failed, Config::Found),
        Some(NO_REPOSITORY) => Config::Missing,
        _ => Config::Failed,
    }
}

/// What a backup does with the repository restic found.
#[derive(Debug, PartialEq, Eq)]
pub enum Opened {
    /// Back up into it.
    Use(String),
    /// There is none, and none was ever backed up into here: make it.
    Initialise,
}

/// From what restic found, what was recorded, and whether a full backup is stamped into this repository (`expected`):
/// use it, make it, or Err with why not. Pure.
pub fn opened(
    known: Option<&Identity>,
    expected: bool,
    config: Config,
) -> std::result::Result<Opened, String> {
    match config {
        Config::Found(id) => match known {
            Some(identity) if identity.repository_id != id => Err(format!(
                "it holds another restic repository ({}) than the one backed up into before ({})",
                short(&id),
                short(&identity.repository_id)
            )),
            _ => Ok(Opened::Use(id)),
        },
        Config::Missing if known.is_some() || expected => Err(
            "the repository backed up into before is not there any more, so the drive or share it is on is not \
             mounted, or it was moved"
                .to_string(),
        ),
        Config::Missing => Ok(Opened::Initialise),
        Config::Failed => Err("restic could not open it".to_string()),
    }
}

/// An id as a person reads it: its first eight characters, as restic shows ids. Pure.
fn short(id: &str) -> &str {
    id.get(..8).unwrap_or(id)
}

/// The filesystem a folder is on, as recorded: `uuid:<UUID>` for a block device that has one, else the device, else
/// `<type>:<source>` for a network share or anything else mounted. None where this machine cannot tell (only Linux
/// is read; elsewhere the repository id alone decides).
#[cfg(target_os = "linux")]
pub fn filesystem_of(path: &Path) -> Option<String> {
    let canonical = std::fs::canonicalize(path).ok()?;
    let mountinfo = std::fs::read_to_string("/proc/self/mountinfo").ok()?;
    let (source, fstype) = mount_of(&mountinfo, &canonical)?;
    Some(filesystem_identity(&source, &fstype, uuid_of(&source)))
}

#[cfg(not(target_os = "linux"))]
pub fn filesystem_of(_path: &Path) -> Option<String> {
    None
}

/// The UUID udev names a block device by (`/dev/disk/by-uuid/<UUID>` links to it).
#[cfg(target_os = "linux")]
fn uuid_of(device: &str) -> Option<String> {
    if !device.starts_with("/dev/") {
        return None;
    }
    let device = std::fs::canonicalize(device).ok()?;
    std::fs::read_dir("/dev/disk/by-uuid")
        .ok()?
        .flatten()
        .find(|entry| std::fs::canonicalize(entry.path()).ok().as_ref() == Some(&device))
        .map(|entry| entry.file_name().to_string_lossy().to_string())
}

/// The mount holding `path` (canonical) in `/proc/self/mountinfo`'s text: its source and filesystem type. The
/// deepest mount point that holds it, and of two at the same point the later, which is the one on top. Pure.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn mount_of(mountinfo: &str, path: &Path) -> Option<(String, String)> {
    let mut best: Option<(usize, String, String)> = None;
    for line in mountinfo.lines() {
        let fields: Vec<&str> = line.split(' ').collect();
        let Some(dash) = fields.iter().position(|field| *field == "-") else {
            continue;
        };
        let (Some(point), Some(fstype), Some(source)) =
            (fields.get(4), fields.get(dash + 1), fields.get(dash + 2))
        else {
            continue;
        };
        let point = PathBuf::from(unescape(point));
        if !path.starts_with(&point) {
            continue;
        }
        let depth = point.components().count();
        if best
            .as_ref()
            .is_none_or(|(deepest, _, _)| depth >= *deepest)
        {
            best = Some((depth, unescape(source), unescape(fstype)));
        }
    }
    best.map(|(_, source, fstype)| (source, fstype))
}

/// mountinfo's octal escapes (`\040` for a space, `\134` for a backslash) put back. Pure.
fn unescape(field: &str) -> String {
    let bytes = field.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        let octal = bytes.get(at + 1..at + 4).filter(|digits| {
            bytes[at] == b'\\' && digits.iter().all(|digit| (b'0'..=b'7').contains(digit))
        });
        match octal.and_then(|digits| u8::from_str_radix(std::str::from_utf8(digits).ok()?, 8).ok())
        {
            Some(byte) => {
                out.push(byte);
                at += 4;
            }
            None => {
                out.push(bytes[at]);
                at += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).to_string()
}

/// How a mount's filesystem is recorded. Pure.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn filesystem_identity(source: &str, fstype: &str, uuid: Option<String>) -> String {
    match uuid {
        Some(uuid) => format!("uuid:{uuid}"),
        None if source.starts_with("/dev/") => format!("device:{source}"),
        None => format!("{fstype}:{source}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "5e0f5d2b8a1c4e7f90a1b2c3d4e5f60718293a4b5c6d7e8f9a0b1c2d3e4f5061";
    const OTHER: &str = "a1b2c3d4e5f60718293a4b5c6d7e8f9a0b1c2d3e4f50615e0f5d2b8a1c4e7f90";

    fn identity(filesystem: Option<&str>) -> Identity {
        Identity {
            repo: "/mnt/nas/backups/work".to_string(),
            repository_id: ID.to_string(),
            filesystem: filesystem.map(str::to_string),
        }
    }

    /* THE BUG THIS GUARDS (2026-12-07): a NAS that was not mounted left an empty mount point, ic made the repository's
    folder in it and ran `restic init` because `restic cat config` failed, and the backup landed on the local disk. */
    #[test]
    fn a_missing_folder_is_made_only_when_it_is_ics_own() {
        let nas = Path::new("/mnt/nas/backups/work");
        let why = folder_problem(nas, false, false, None, None).expect("refused");
        assert!(why.contains("/mnt/nas/backups/work is not there"), "{why}");
        assert!(why.contains("not mounted"), "{why}");
        // Even with nothing recorded yet: the first backup into it is no reason to make it either.
        assert!(folder_problem(nas, false, false, Some(&identity(None)), None).is_some());
        // ic's own folder under ~/.intentic is made when it is missing.
        assert_eq!(
            folder_problem(
                Path::new("/home/ada/.intentic/backups/work/repo"),
                false,
                true,
                None,
                None
            ),
            None
        );
    }

    #[test]
    fn a_folder_on_another_filesystem_than_recorded_is_refused_and_one_that_cannot_be_told_is_not()
    {
        let nas = Path::new("/mnt/nas/backups/work");
        let known = identity(Some("nfs4:nas.local:/volume1/backups"));
        let why = folder_problem(
            nas,
            true,
            false,
            Some(&known),
            Some("uuid:8d1e6c7a-0b59-4f0e-9a51-1d2c3b4a5f60"),
        )
        .expect("refused");
        assert!(why.contains("another filesystem"), "{why}");
        assert_eq!(
            folder_problem(
                nas,
                true,
                false,
                Some(&known),
                Some("nfs4:nas.local:/volume1/backups")
            ),
            None
        );
        assert_eq!(folder_problem(nas, true, false, Some(&known), None), None);
        assert_eq!(
            folder_problem(nas, true, false, Some(&identity(None)), Some("uuid:x")),
            None
        );
        assert_eq!(folder_problem(nas, true, false, None, Some("uuid:x")), None);
    }

    #[test]
    fn restic_is_asked_for_its_config_and_only_no_repository_is_missing() {
        let config =
            format!(r#"{{"version":2,"id":"{ID}","chunker_polynomial":"3a4c1b2d5e6f07"}}"#);
        assert_eq!(
            config_of(Some(0), &format!("{config}\n")),
            Config::Found(ID.to_string())
        );
        assert_eq!(config_of(Some(NO_REPOSITORY), ""), Config::Missing);
        // A wrong password (12), a lock (11), a share that did not answer (1), a time-out, or a config without an id
        // are failures, never "no repository".
        for code in [Some(1), Some(11), Some(12), Some(130), None] {
            assert_eq!(config_of(code, ""), Config::Failed, "{code:?}");
        }
        assert_eq!(config_of(Some(0), "not json"), Config::Failed);
        assert_eq!(config_of(Some(0), r#"{"version":2}"#), Config::Failed);
    }

    #[test]
    fn a_repository_is_made_only_where_none_was_ever_backed_up_into() {
        assert_eq!(opened(None, false, Config::Missing), Ok(Opened::Initialise));
        // Recorded, or stamped by an ic from before the records: it is gone, so the run stops.
        let gone = opened(Some(&identity(None)), false, Config::Missing).unwrap_err();
        assert!(gone.contains("not there any more"), "{gone}");
        assert!(opened(None, true, Config::Missing).is_err());
        // Nothing but "no repository" makes one.
        assert!(opened(None, false, Config::Failed).is_err());
        assert!(opened(Some(&identity(None)), true, Config::Failed).is_err());
    }

    #[test]
    fn another_repository_where_the_recorded_one_was_is_refused() {
        assert_eq!(
            opened(Some(&identity(None)), true, Config::Found(ID.to_string())),
            Ok(Opened::Use(ID.to_string()))
        );
        let other = opened(
            Some(&identity(None)),
            true,
            Config::Found(OTHER.to_string()),
        )
        .unwrap_err();
        assert!(
            other.contains("another restic repository (a1b2c3d4)") && other.contains("(5e0f5d2b)"),
            "{other}"
        );
        // Nothing recorded yet (an ic from before the records): the repository there is adopted.
        assert_eq!(
            opened(None, true, Config::Found(OTHER.to_string())),
            Ok(Opened::Use(OTHER.to_string()))
        );
    }

    #[test]
    fn the_record_holds_for_its_own_repository_only() {
        let home = tempfile::tempdir().unwrap();
        let nas = Location::Folder(PathBuf::from("/mnt/nas/backups/work"));
        assert_eq!(recorded_in(home.path(), "work", &nas), None);
        record_in(home.path(), "work", &identity(Some("uuid:x"))).unwrap();
        assert_eq!(
            recorded_in(home.path(), "work", &nas),
            Some(identity(Some("uuid:x")))
        );
        let elsewhere = Location::Folder(PathBuf::from("/media/usb/work"));
        assert_eq!(recorded_in(home.path(), "work", &elsewhere), None);
        assert_eq!(recorded_in(home.path(), "other", &nas), None);
    }

    const MOUNTINFO: &str = "\
22 1 259:3 /ostree/deploy/default/deploy/4b7a91c2.0 / ro,relatime shared:1 - xfs /dev/nvme0n1p3 rw,attr2
23 22 259:3 /ostree/deploy/default/var /var rw,relatime shared:2 - xfs /dev/nvme0n1p3 rw,attr2
61 23 0:52 / /var/mnt/nas rw,relatime shared:30 - nfs4 nas.local:/volume1/backups rw,vers=4.2
62 23 8:17 / /var/mnt/usb\\040disk rw,relatime shared:31 - exfat /dev/sdb1 rw
63 23 0:53 / /var/mnt/nas rw,relatime shared:32 - cifs //nas/backups rw
";

    #[test]
    fn the_mount_holding_a_folder_is_the_deepest_and_the_one_on_top() {
        assert_eq!(
            mount_of(
                MOUNTINFO,
                Path::new("/var/home/intentic/.intentic/backups/work/repo")
            ),
            Some(("/dev/nvme0n1p3".to_string(), "xfs".to_string()))
        );
        // Two mounts at one point: the later one is what the folder is on.
        assert_eq!(
            mount_of(MOUNTINFO, Path::new("/var/mnt/nas/work")),
            Some(("//nas/backups".to_string(), "cifs".to_string()))
        );
        assert_eq!(
            mount_of(MOUNTINFO, Path::new("/var/mnt/usb disk/work")),
            Some(("/dev/sdb1".to_string(), "exfat".to_string()))
        );
        // A path that only shares a prefix with a mount point is not under it.
        assert_eq!(
            mount_of(MOUNTINFO, Path::new("/var/mnt/nasty")),
            Some(("/dev/nvme0n1p3".to_string(), "xfs".to_string()))
        );
        assert_eq!(mount_of("", Path::new("/x")), None);
        assert_eq!(unescape(r"D:\134backups"), r"D:\backups");
    }

    #[test]
    fn a_filesystem_is_its_uuid_else_its_device_else_its_share() {
        assert_eq!(
            filesystem_identity("/dev/sdb1", "exfat", Some("1A2B-3C4D".to_string())),
            "uuid:1A2B-3C4D"
        );
        assert_eq!(
            filesystem_identity("/dev/sdb1", "exfat", None),
            "device:/dev/sdb1"
        );
        assert_eq!(
            filesystem_identity("nas.local:/volume1/backups", "nfs4", None),
            "nfs4:nas.local:/volume1/backups"
        );
    }
}
