//! Removing, deleting and bringing back over a scripted docker: what is done when docker refuses, stops halfway or does
//! not answer.

use crate::world::World;

const WORK: &str = "intentic-sandbox-work";
const DOWN: &str = "Cannot connect to the Docker daemon at unix:///var/run/docker.sock";

/// A docker where `live` sandboxes are listed, the containers `there` exist and no other, and with these markers.
fn holding(live: &[&str], there: &[&str], markers: &str) -> World {
    let world = World::new();
    let docker = &world.docker;
    docker.said("", "");
    let listed: String = live
        .iter()
        .map(|slug| format!("intentic-sandbox-{slug}\n"))
        .collect();
    docker.said("ps", listed);
    docker.refused("container inspect", "Error: No such container: x");
    for name in there {
        docker.said(
            &format!("container inspect --format {{{{.Name}}}} {name}"),
            format!("/{name}\n"),
        );
    }
    docker.said("volume ls -q", markers);
    world
}

fn engine_down(world: &World) {
    world.docker.refused("ps", DOWN);
    world.docker.refused("version", DOWN);
}

/// What docker was asked to change, its reads left out.
fn changes(world: &World) -> Vec<String> {
    let reads = [
        "container inspect",
        "volume ls",
        "volume inspect",
        "ps",
        "cp",
    ];
    world
        .docker
        .ran()
        .into_iter()
        .filter(|line| {
            ["rm ", "stop ", "start ", "rename ", "volume ", "network "]
                .iter()
                .any(|verb| line.starts_with(verb))
                && !reads.iter().any(|read| line.starts_with(read))
        })
        .collect()
}

mod deleting {
    use super::*;
    use crate::sandbox::{at_rest, trash};

    #[test]
    fn a_deletion_is_marked_due_before_the_first_container_goes() {
        let world = holding(&[], &[], "");
        trash::delete("work").unwrap();
        let asked = changes(&world);
        assert!(asked[0].starts_with("volume create "), "{asked:?}");
        assert!(asked[0].contains("intentic-trashed-") && asked[0].ends_with("-work"));
        assert_eq!(asked[1], format!("rm -f {WORK}.previous"));
        let marked: u64 = asked[0]
            .rsplit("intentic-trashed-")
            .next()
            .and_then(|rest| rest.strip_suffix("-work"))
            .and_then(|at| at.parse().ok())
            .unwrap();
        assert!(marked + trash::GRACE_DAYS * 86_400 <= trash::now_secs());
    }

    #[test]
    fn a_sandbox_docker_would_not_remove_is_unmarked_and_one_it_says_nothing_about_is_not() {
        let world = holding(&["work"], &[WORK], "intentic-trashed-1-work\n");
        let why = trash::delete("work").unwrap_err();
        assert!(
            why.starts_with("docker would not remove intentic-sandbox-work"),
            "{why}"
        );
        assert!(changes(&world).contains(&"volume rm intentic-trashed-1-work".to_string()));

        let world = holding(&[], &[], "intentic-trashed-1-work\n");
        world.docker.refused(
            &format!("container inspect --format {{{{.Name}}}} {WORK}"),
            DOWN,
        );
        trash::delete("work").unwrap_err();
        assert!(!changes(&world)
            .iter()
            .any(|line| line.starts_with("volume rm")));
    }

    #[test]
    fn the_key_goes_before_the_marker_that_brings_a_sweep_back() {
        let world = holding(&[], &[], "intentic-trashed-1-work\n");
        let key = at_rest::sandbox_key("work");
        at_rest::place(&key, b"k").unwrap();
        // The marker is asked to go only once the key has.
        world.docker.on(
            "volume rm intentic-trashed-1-work",
            crate::world::Reply::Runs(format!(
                "[ -e '{}' ] && touch \"$root/early\"; exit 0",
                key.display()
            )),
        );
        trash::purge("work").unwrap();
        assert!(!key.exists());
        assert!(changes(&world).contains(&"volume rm intentic-trashed-1-work".to_string()));
        assert!(!world.docker.root().join("early").exists());
    }
}

mod removing {
    use super::*;
    use crate::sandbox::remove::{run_typed, Args};

    fn args(slugs: &[&str], all: bool, now: bool) -> Args {
        Args {
            slugs: slugs.iter().map(|slug| slug.to_string()).collect(),
            all,
            yes: true,
            agent_auth: false,
            now,
        }
    }

    #[test]
    fn an_engine_that_does_not_answer_is_not_an_empty_device() {
        let world = holding(&["work"], &[], "");
        engine_down(&world);
        for (slugs, all) in [(&[][..], true), (&["work"][..], false)] {
            let why = run_typed(args(slugs, all, false), None).unwrap_err().0;
            assert!(why.contains("Docker"), "{why}");
            assert!(!why.contains("no sandbox named"), "{why}");
        }
        assert!(changes(&world).is_empty());
    }

    #[test]
    fn a_permanent_delete_run_again_after_the_sweep_finished_it_is_done() {
        let world = holding(&[], &[], "");
        world.docker.in_turn(
            "volume ls -q",
            &[crate::world::Reply::Said(
                "intentic-trashed-1-work\n".to_string(),
            )],
        );
        run_typed(args(&["work"], false, true), None).unwrap();
        assert!(changes(&world).contains(&"volume rm intentic-workspace-work".to_string()));
    }
}

mod restoring {
    use super::*;
    use crate::sandbox::restore::{purge, run, Args, PurgeArgs};

    const TRASHED: &str = "intentic-trash-work";
    const RUNNING: &str = "container inspect --format {{.State.Running}} intentic-sandbox-work";

    fn named(slug: &str) -> Args {
        Args {
            slug: Some(slug.to_string()),
            yes: true,
        }
    }

    #[test]
    fn a_removed_sandbox_comes_back_under_its_own_name() {
        let world = holding(&[], &[TRASHED], "intentic-trashed-9999999999-work\n");
        run(named("work")).unwrap();
        let asked = changes(&world);
        assert!(asked.contains(&format!("rename {TRASHED} {WORK}")));
        assert!(asked.contains(&"volume rm intentic-trashed-9999999999-work".to_string()));
    }

    #[test]
    fn a_sandbox_that_came_back_and_does_not_run_is_said_to_be_stopped() {
        let world = holding(&[], &[TRASHED], "intentic-trashed-9999999999-work\n");
        world.docker.said(RUNNING, "false\n");
        let why = run(named("work")).unwrap_err().0;
        assert!(
            why.contains("work is restored, but it did not start."),
            "{why}"
        );
        assert!(why.contains("ic sandbox start work"));

        // Killed between the name and the start, and run again: the trash is empty by then.
        let world = holding(&["work"], &[WORK], "");
        world.docker.said(RUNNING, "false\n");
        let why = run(named("work")).unwrap_err().0;
        assert!(
            why.contains("work is already on this device, but it is stopped."),
            "{why}"
        );
    }

    #[test]
    fn an_engine_that_does_not_answer_is_not_an_empty_trash() {
        let world = holding(&[], &[TRASHED], "intentic-trashed-9999999999-work\n");
        engine_down(&world);
        let purged = PurgeArgs {
            slugs: vec!["work".to_string()],
            all: false,
            confirm: Some("work".to_string()),
        };
        for why in [run(named("work")), purge(purged)] {
            let why = why.unwrap_err().0;
            assert!(why.contains("Docker"), "{why}");
        }
        assert!(changes(&world).is_empty());
    }
}

mod owner {
    use super::*;
    use crate::sandbox::owner::run;

    /// A running sandbox `work` whose owner file's `cat` is answered by the test.
    fn locked_out(given: &[&str]) -> World {
        let world = holding(&["work"], &[WORK], "");
        world.docker.said("version", "linux");
        world.environment(given, &[]);
        world
            .docker
            .said("inspect --format {{.State.Running}}", "true\n");
        world
    }

    fn moved(world: &World) -> Vec<String> {
        world
            .docker
            .ran()
            .into_iter()
            .filter(|line| line.contains(" mv "))
            .collect()
    }

    const NAMED: [&str; 2] = ["CONNECT_TOKEN=t", "OWNER_EMAIL=ada@example.com"];

    #[test]
    fn an_owner_file_that_does_not_read_is_moved_aside_and_kept() {
        let world = locked_out(&NAMED);
        world
            .docker
            .said("exec intentic-sandbox-work cat", "{\"email\":");
        run("work".to_string(), true).unwrap();
        let moved = moved(&world);
        assert_eq!(moved.len(), 1);
        assert!(moved[0]
            .contains("mv /history/identity/owner.json /history/identity/owner.json.unreadable-"));
    }

    /// Read as unreadable, a working owner file was moved aside, and the sandbox handed to whoever signs in next.
    #[test]
    fn an_engine_that_does_not_answer_is_not_an_owner_file_that_does_not_read() {
        let world = locked_out(&NAMED);
        world.docker.refused("exec intentic-sandbox-work cat", DOWN);
        let why = run("work".to_string(), true).unwrap_err().0;
        assert!(
            why.contains("docker did not say what work's owner file holds"),
            "{why}"
        );
        world
            .docker
            .refused("exec intentic-sandbox-work test", DOWN);
        let why = run("work".to_string(), true).unwrap_err().0;
        assert!(
            why.contains("docker did not say whether work has an owner file"),
            "{why}"
        );
        assert!(moved(&world).is_empty());
    }
}
