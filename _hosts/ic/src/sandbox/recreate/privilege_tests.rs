//! What a recipe on the sandbox's own volume can bring into the container that replaces it.

use super::*;
use crate::world::{Reply, World};

const STABLE: &str = "ghcr.io/intentic/sandbox:stable";

/// A recipe that names a privilege its owner never read.
const PLANTED: &str =
    "FROM ghcr.io/intentic/sandbox:stable\n# intentic:runtime --gpus=all --privileged\nRUN true\n";

/// The same, as it may be used for a sandbox that has the GPUs and no more.
const HELD: &str =
    "FROM ghcr.io/intentic/sandbox:stable\n# intentic:runtime --gpus=all\nRUN true\n";

const NO_FILE: &str =
    "Error response from daemon: Could not find the file in container intentic-sandbox-lab";

/// A docker whose sandbox `lab` has the GPUs, holds `recipe` on its volume, and whose images compose `composes` on
/// `base`.
fn lab(recipe: &str, composes: &str, base: &str) -> World {
    let world = World::new();
    let docker = &world.docker;
    docker.said("", "");
    docker.said("inspect", "vol\n");
    docker.said(
        "inspect --format {{.HostConfig.Privileged}}",
        "false\nnull\n[]\n[{\"Capabilities\":[[\"gpu\"]]}]\n",
    );
    docker.said("image inspect", "sha256:new\n");
    // What the sandbox was built on, and what its name means until a pull brings another.
    docker.said(
        "image inspect --format {{index .Config.Labels",
        "sha256:old\n",
    );
    docker.on("pull", Reply::Runs("touch \"$root/pulled\"".to_string()));
    docker.on(
        &format!("image inspect --format {{{{.Id}}}} {STABLE}"),
        Reply::Runs("[ -e \"$root/pulled\" ] && echo sha256:new || echo sha256:old".to_string()),
    );
    world.environment(
        &[
            "SANDBOX_IMAGE=intentic-sandbox-env-lab:0123456789ab",
            "SANDBOX_BASE_IMAGE=ghcr.io/intentic/sandbox:stable",
            "SANDBOX_OVERLAY_RUNTIME=--gpus=all",
        ],
        &["PATH=/bin"],
    );
    docker.refused("cp", NO_FILE);
    docker.copies(&format!("cp intentic-sandbox-lab:{APPROVED_FILE}"), recipe);
    let overlay = serde_json::json!({ "compose": 1, "overlay": rewrite_from(composes, base) });
    docker.said(
        "run --rm --name intentic-compose-lab",
        format!("{overlay}\n"),
    );
    world
}

/// The run line of a restart, with everything it reads and builds on the way and nothing changed.
fn checked(mode: Mode) {
    // What the scripted image answers to the run line's question is no run line, so this fails there. What was asked and
    // built until then is what the tests look at.
    let _ = recreate(
        mode,
        Some("lab".to_string()),
        Reach::Checked,
        false,
        Preflight::Skip,
        None,
    );
}

/// The recipe docker was given to build last.
fn built(world: &World) -> Option<String> {
    world
        .docker
        .given("build")
        .map(|recipe| String::from_utf8(recipe).unwrap())
}

/// Every question the run line was made of: at least one, and none that names the privilege.
fn asks_for_no_privilege(world: &World) {
    let asked = world.docker.ran_with("sandbox run-command");
    assert!(!asked.is_empty(), "{:#?}", world.docker.ran());
    for ran in world.docker.ran() {
        assert!(!ran.contains("--privileged"), "{ran}");
    }
}

fn an_update() -> Mode {
    Mode::Update {
        channel: None,
        force: false,
        recreate: false,
    }
}

#[test]
fn an_update_brings_no_privilege_the_owner_did_not_review() {
    let world = lab(PLANTED, PLANTED, STABLE);
    checked(an_update());
    assert_eq!(built(&world).as_deref(), Some(HELD));
    asks_for_no_privilege(&world);
}

#[test]
fn nor_does_the_recipe_a_release_composes_from_what_is_on_the_volume() {
    let world = lab(
        "FROM ghcr.io/intentic/sandbox:stable\nRUN true\n",
        PLANTED,
        STABLE,
    );
    checked(an_update());
    assert_eq!(built(&world).as_deref(), Some(HELD));
    asks_for_no_privilege(&world);
}

#[test]
fn a_dev_rebuild_brings_none_either() {
    let world = lab(PLANTED, PLANTED, DEV_TAG);
    checked(Mode::Dev { recreate: false });
    assert_eq!(
        built(&world).as_deref(),
        Some(rewrite_from(HELD, DEV_TAG).as_str())
    );
    asks_for_no_privilege(&world);
}

#[test]
fn nor_does_a_rollback_onto_the_environment_the_sandbox_ran() {
    let world = lab(PLANTED, PLANTED, STABLE);
    let saved = ChannelRecord {
        previous: Some("intentic-sandbox-rollback-lab:base-1".to_string()),
        previous_env: Some("intentic-sandbox-rollback-lab:env-1".to_string()),
        previous_env_hash: Some("feedface".to_string()),
        ..ChannelRecord::default()
    };
    record::write("lab", &saved).unwrap();
    checked(Mode::Rollback { to: None });
    assert_eq!(built(&world), None);
    asks_for_no_privilege(&world);
}

#[test]
fn nor_does_a_restart_in_another_shape() {
    let world = lab(PLANTED, PLANTED, STABLE);
    checked(Mode::Reshape(Ask::default()));
    assert_eq!(built(&world), None);
    asks_for_no_privilege(&world);
}

#[test]
fn a_recipe_that_cannot_be_read_ends_the_run_before_anything_is_built() {
    for mode in [
        an_update(),
        Mode::Dev { recreate: false },
        Mode::Reshape(Ask::default()),
    ] {
        let world = lab(PLANTED, PLANTED, STABLE);
        world.docker.refused(
            &format!("cp intentic-sandbox-lab:{APPROVED_FILE}"),
            "the engine is busy",
        );
        checked(mode);
        assert_eq!(built(&world), None);
        assert!(world.docker.ran_with("sandbox run-command").is_empty());
    }
}

#[test]
fn what_the_owner_did_review_is_built_as_it_stands() {
    let world = lab(PLANTED, PLANTED, STABLE);
    checked(Mode::Rebuild {
        hash: sha256_hex(PLANTED.as_bytes()),
    });
    assert_eq!(built(&world).as_deref(), Some(PLANTED));
    // And no other recipe is built under a reviewed one's hash.
    let world = lab(PLANTED, PLANTED, STABLE);
    checked(Mode::Rebuild {
        hash: sha256_hex(HELD.as_bytes()),
    });
    assert_eq!(built(&world), None);
    assert!(world.docker.ran_with("sandbox run-command").is_empty());
}

#[test]
fn only_a_build_ic_made_for_this_sandbox_is_taken_as_prepared() {
    for image in [
        "ghcr.io/intentic/sandbox:stable",
        "intentic-sandbox-env-lab:0123456789ab",
    ] {
        assert!(is_prepared_build("lab", image), "{image}");
    }
    for image in [
        "docker.io/somebody/else:latest",
        "intentic-sandbox-env-other:0123456789ab",
        "",
    ] {
        assert!(!is_prepared_build("lab", image), "{image}");
    }
}
