//! Backups and restores over a scripted docker: what is left alone when a run does not end as it should.

use super::*;
use crate::sandbox::backup_drive::run_to;
use crate::world::{log, Reply, World};

const HERE: &str = "intentic-sandbox-a";
const SUMMARY: &str =
    r#"{"message_type":"summary","snapshot_id":"1234abcd5678","total_bytes_processed":77}"#;
const RUNNING: &str = "inspect --format {{.State.Running}} intentic-sandbox-a";

/// A running sandbox `a` with its volumes, on a docker whose restic does what the test says.
fn running(restic: Reply) -> World {
    let world = World::new();
    let docker = &world.docker;
    docker.said("", "");
    docker.said("version", "linux");
    docker.said("ps", format!("{HERE}\n"));
    docker.said("container inspect", "[]");
    docker.said("inspect", "vol\n");
    docker.said("inspect --format {{json .}}", "{}");
    docker.said(RUNNING, "true\n");
    docker.on("run -e RESTIC_PROGRESS_FPS=0.5 --label", restic.clone());
    docker.on("run --label", restic);
    world
}

/// The commands that touch the sandbox, and the restores, in order.
fn steps(world: &World) -> Vec<String> {
    world
        .docker
        .ran()
        .into_iter()
        .filter_map(|line| {
            if line.contains("restic restore") {
                return Some("restore".to_string());
            }
            ["stop ", "start "]
                .iter()
                .any(|verb| line.starts_with(verb))
                .then_some(line)
        })
        .collect()
}

mod restoring {
    use super::*;

    /// Restic, which finds no key in the snapshot and then restores it, or not.
    fn restic(restores: bool) -> Reply {
        let ends = if restores { 0 } else { 1 };
        Reply::Runs(format!(
            "case \"$*\" in *'restic restore'*) exit {ends} ;; *) echo {NO_SEALED_KEY} ;; esac"
        ))
    }

    fn into_itself(world: &World) -> Result<()> {
        let repo = Repo {
            location: Location::Folder(repo_dir("a")),
            key: key_path("a"),
        };
        std::fs::create_dir_all(repo_dir("a")).unwrap();
        at_rest::place(&repo.key, b"0123").unwrap();
        world.docker.forget();
        restore_into("a", &repo, "abcdef01", "a", true, &log())
    }

    #[test]
    fn a_restore_writes_over_a_stopped_sandbox_and_starts_it_again() {
        let world = running(restic(true));
        into_itself(&world).unwrap();
        assert_eq!(
            steps(&world),
            [
                format!("stop {HERE}"),
                "restore".into(),
                format!("start {HERE}")
            ]
        );
    }

    /// `docker stop`'s answer was not looked at, so a daemon that ran on had its database replaced under it.
    #[test]
    fn a_sandbox_that_could_not_be_stopped_is_not_written_over() {
        let world = running(restic(true));
        world.docker.refused("stop", "cannot stop container");
        let why = into_itself(&world).unwrap_err().0;
        assert!(
            why.contains("Nothing was restored: a could not be stopped."),
            "{why}"
        );
        assert_eq!(steps(&world), [format!("stop {HERE}")]);

        // Not running all the same: nothing writes, so the files go in.
        world.docker.said(RUNNING, "false\n");
        into_itself(&world).unwrap();
        assert!(steps(&world).contains(&"restore".to_string()));
    }

    /// "which is starting again" was said of a sandbox that stayed down.
    #[test]
    fn a_sandbox_that_does_not_start_after_its_restore_is_said() {
        for restored in [true, false] {
            let world = running(restic(restored));
            world.docker.refused("start", "port is taken");
            let why = into_itself(&world).unwrap_err().0;
            assert!(why.contains("ic sandbox start a"), "{why}");
            assert_eq!(
                why.contains("is restored into a, but it did not start again"),
                restored
            );
        }
    }
}

#[test]
fn a_backup_key_a_killed_run_left_empty_is_made_again() {
    let world = World::new();
    let path = key_path("a");
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, "\n").unwrap();
    ensure_key("a").unwrap();
    let made = std::fs::read_to_string(&path).unwrap();
    assert_eq!(made.len(), 64);
    ensure_key("a").unwrap();
    assert_eq!(std::fs::read_to_string(&path).unwrap(), made);
    drop(world);
}

/// A run that failed can leave a newest snapshot that lacks files, and then the one below it is the only whole backup.
#[test]
fn a_repository_of_several_is_trimmed_only_when_its_newest_snapshot_is_a_whole_one() {
    // Which is the newest is read off the files, and is not known of two that say the same.
    for (marked, first, second, trims) in [
        (Some("bbbb2222"), 1_000, 2_000, true),
        (Some("aaaa1111"), 1_000, 2_000, false),
        (Some("aaaa1111"), 2_000, 2_000, false),
        (Some("bbbb2222"), 2_000, 1_000, false),
        (None, 1_000, 2_000, true),
        (None, 1_000, 4_000, false),
    ] {
        let world = running(Reply::Said(String::new()));
        let snapshots = repo_dir("a").join("snapshots");
        std::fs::create_dir_all(&snapshots).unwrap();
        at_rest::place(&key_path("a"), b"0123").unwrap();
        for (id, at) in [("aaaa1111cccc", first), ("bbbb2222cccc", second)] {
            let file = std::fs::File::create(snapshots.join(id)).unwrap();
            file.set_modified(std::time::UNIX_EPOCH + Duration::from_secs(at))
                .unwrap();
        }
        let ours = Location::Folder(repo_dir("a"));
        std::fs::write(last_path("a"), last_full_body_of(3_000_000, &ours, marked)).unwrap();
        trim_to_one("a");
        assert_eq!(
            world
                .docker
                .ran()
                .iter()
                .any(|line| line.contains("restic forget")),
            trims,
            "{marked:?} {first} {second}"
        );
    }
}

mod on_a_drive {
    use super::*;

    fn restic_runs(world: &World) -> Vec<String> {
        let mut runs = world.docker.ran_with("run ");
        runs.retain(|line| line.contains("restic "));
        runs
    }

    /// restic writes there as root and then gives every file in it to this user.
    #[cfg(unix)]
    #[test]
    fn a_link_on_the_drive_is_not_followed() {
        let world = running(Reply::Said(SUMMARY.to_string()));
        let drive = tempfile::tempdir().unwrap();
        let elsewhere = tempfile::tempdir().unwrap();
        let folder = drive.path().join("intentic-backups");
        std::fs::create_dir(&folder).unwrap();
        std::os::unix::fs::symlink(elsewhere.path(), folder.join("a")).unwrap();
        run_to(
            Some("a".to_string()),
            false,
            drive.path().to_path_buf(),
            true,
        )
        .unwrap_err();
        assert!(restic_runs(&world).is_empty());
        assert_eq!(std::fs::read_dir(elsewhere.path()).unwrap().count(), 0);
    }

    #[test]
    fn the_older_backup_goes_only_once_the_index_names_the_new_one() {
        let drive = tempfile::tempdir().unwrap();
        let index = drive.path().join("intentic-backups/a/sandbox.json");
        let world = running(Reply::Runs(format!(
            "case \"$*\" in *'restic forget'*) [ -e '{}' ] || touch \"$root/early\" ;; *) echo '{SUMMARY}' ;; esac",
            index.display()
        )));
        run_to(
            Some("a".to_string()),
            false,
            drive.path().to_path_buf(),
            true,
        )
        .unwrap();
        let runs = restic_runs(&world);
        assert!(runs.last().unwrap().contains("restic forget"), "{runs:#?}");
        assert!(!world.docker.root().join("early").exists());
        let index: Value = serde_json::from_str(&std::fs::read_to_string(index).unwrap()).unwrap();
        assert_eq!(index["bytes"], 77);
    }
}
