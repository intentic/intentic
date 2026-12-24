//! The steps that delete, against a docker and a home made for each test: what goes, what stays, and what is said of it.

use super::inventory::{Inventory, SandboxRow};
use super::plan::Facts;
use super::*;
use crate::world::{Reply, World};

/// A computer whose docker holds these containers and volumes, and really loses those it is told to remove.
fn device(containers: &[String], volumes: &[&str]) -> World {
    let world = World::new();
    let docker = &world.docker;
    let lines = |names: String| {
        if names.is_empty() {
            names
        } else {
            names + "\n"
        }
    };
    let root = docker.root();
    std::fs::write(root.join("containers"), lines(containers.join("\n"))).unwrap();
    std::fs::write(root.join("volumes"), lines(volumes.join("\n"))).unwrap();
    let runs = |words: &str, script: &str| docker.on(words, Reply::Runs(script.to_string()));
    let removes = |file: &str| {
        format!(
            "for name; do grep -vxF -- \"$name\" \"$root/{file}\" > \"$root/next\"; mv \"$root/next\" \"$root/{file}\"; done"
        )
    };
    docker.said("", "");
    docker.said("version", "linux\n");
    runs("ps", "cat \"$root/containers\"");
    runs("rm -f", &removes("containers"));
    runs(
        "container inspect",
        "for name; do :; done; grep -qxF -- \"$name\" \"$root/containers\" && echo \"/$name\" && exit; echo 'Error response from daemon: No such container' >&2; exit 1",
    );
    runs("volume ls", "cat \"$root/volumes\"");
    docker.said("volume ls -q --filter name=intentic-trashed-", "");
    runs("volume rm", &removes("volumes"));
    docker.refused(
        "volume inspect",
        "Error response from daemon: no such volume",
    );
    for name in [
        "keys/k",
        "logs/a.log",
        "logs/desktop-1.log",
        "ic/bin/ic",
        "engine-cache/x",
    ] {
        holds(&world, name);
    }
    world
}

fn holds(world: &World, name: &str) {
    let path = world.home().join(name);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, "x").unwrap();
}

fn has(world: &World, name: &str) -> bool {
    world.home().join(name).exists()
}

fn container(slug: &str) -> String {
    format!("intentic-sandbox-{slug}")
}

/// What was read before the question: these sandboxes.
fn told_of(slugs: &[&str]) -> Inventory {
    Inventory {
        facts: Facts {
            sandboxes: slugs.len(),
            docker: true,
            ..Facts::default()
        },
        rows: slugs
            .iter()
            .map(|slug| SandboxRow {
                slug: slug.to_string(),
                bytes: None,
            })
            .collect(),
        app: None,
    }
}

/// How each step ended, for an uninstall of everything.
fn everything(inventory: &Inventory) -> Vec<String> {
    let mut run = Run {
        inventory,
        choice: Choice::Everything,
        without_app: true,
        by: "a test",
        failed: Vec::new(),
        kept: Vec::new(),
        spared: false,
    };
    [Step::Sandboxes, Step::Files]
        .into_iter()
        .map(|step| match run_step(step, &mut run) {
            End::Done(note) => note.unwrap_or_else(|| "done".to_string()),
            End::Skipped(why) => format!("skipped: {why}"),
            End::Left { problem, fix } => format!("{problem} / {fix}"),
        })
        .collect()
}

/// The commands that delete something of docker's.
fn deletions(world: &World) -> Vec<String> {
    world
        .docker
        .ran()
        .into_iter()
        .filter(|line| {
            ["rm ", "volume rm ", "network rm ", "image rm "]
                .iter()
                .any(|verb| line.starts_with(verb))
        })
        .collect()
}

#[test]
fn what_was_named_goes_with_its_records_and_the_rest_of_ics_home() {
    let world = device(&[container("u1a"), container("u1b")], &[]);
    holds(&world, "sandbox-u1a.channel");
    assert_eq!(everything(&told_of(&["u1a", "u1b"])), ["done", "done"]);
    assert_eq!(
        std::fs::read_to_string(world.docker.root().join("containers")).unwrap(),
        ""
    );
    for name in ["keys", "logs", "engine-cache", "sandbox-u1a.channel"] {
        assert!(!has(&world, name), "{name}");
    }
    assert!(has(&world, "ic/bin/ic"));
}

#[test]
fn a_sandbox_that_turns_up_after_the_question_is_not_deleted_and_keeps_what_it_needs() {
    let world = device(
        &[container("u2a"), container("u2new")],
        &["intentic-workspace-u2new", "intentic-dev-agent-auth"],
    );
    world
        .docker
        .said("image ls", "ghcr.io/intentic/sandbox:stable 1a\n");
    let ends = everything(&told_of(&["u2a"]));
    assert_eq!(
        ends,
        [
            "1 sandbox that this uninstall did not name was kept: u2new. / ic uninstall, which names it before anything is deleted",
            "done",
        ]
    );
    let gone = deletions(&world);
    assert!(gone.iter().any(|line| line.contains(&container("u2a"))));
    for line in &gone {
        assert!(
            !line.contains("u2new") && !line.contains("agent-auth") && !line.starts_with("image"),
            "{line}"
        );
    }
    for name in ["keys/k", "logs/a.log"] {
        assert!(has(&world, name), "{name}");
    }
    assert!(!has(&world, "logs/desktop-1.log") && !has(&world, "engine-cache"));
}

#[test]
fn a_sandbox_that_could_not_be_deleted_keeps_its_key_and_its_records() {
    let world = device(&[container("u3a"), container("u3b")], &[]);
    world.docker.refused(
        &format!("rm -f {}", container("u3b")),
        "Error response from daemon: permission denied",
    );
    for name in ["sandbox-u3a.channel", "sandbox-u3b.channel"] {
        holds(&world, name);
    }
    let ends = everything(&told_of(&["u3a", "u3b"]));
    assert!(ends[0].contains("u3b") && ends[0].ends_with(" / ic uninstall, once Docker answers"));
    assert!(has(&world, "keys/k") && has(&world, "sandbox-u3b.channel"));
    // The other is gone, and a run that finds no Docker any more has nothing to ask about it.
    assert!(!has(&world, "sandbox-u3a.channel"));
}

#[test]
fn a_docker_that_stops_answering_after_the_question_leaves_the_sandboxes_and_their_keys() {
    for silent in ["ps", "volume ls -q --filter name=intentic-trashed-"] {
        let world = device(&[container("u4a")], &[]);
        world
            .docker
            .refused(silent, "Cannot connect to the Docker daemon");
        assert_eq!(
            everything(&told_of(&["u4a"])),
            [
                "Docker did not answer, so the sandboxes on this device could not be deleted. / start Docker, then run ic uninstall again",
                "done",
            ],
            "{silent}"
        );
        assert!(deletions(&world).is_empty(), "{silent}");
        assert!(has(&world, "keys/k") && has(&world, "logs/a.log"));
    }
}

#[test]
fn a_volume_that_stays_is_named() {
    let world = device(&[container("u5a")], &["intentic-move-u5-left", "mine"]);
    world.docker.refused(
        "volume rm -f intentic-move-u5-left",
        "Error response from daemon: volume is in use",
    );
    assert_eq!(
        everything(&told_of(&["u5a"])),
        [
            "Docker did not delete intentic-move-u5-left. / ic uninstall, once nothing uses it",
            "done",
        ]
    );
    assert!(!has(&world, "keys/k"));
}
