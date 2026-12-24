//! What the watch does with a swap it finds cut off, or on probation.

use super::*;
use crate::world::{Reply, World};

const BOX: &str = "intentic-sandbox-abc";
const PARKED: &str = "intentic-sandbox-abc.previous";
const NO_SUCH: &str = "Error response from daemon: No such container";

/// A sandbox whose record says a swap to 1.1.0 began long ago, in `phase`, by an ic that last said it was alive at
/// `alive`.
fn swapping(phase: Phase, alive: Option<u64>) -> World {
    let world = World::new();
    let before = ChannelRecord {
        channel: Some("stable".to_string()),
        current_version: Some("1.0.0".to_string()),
        ..ChannelRecord::default()
    };
    let swap = Swap {
        phase,
        at: 1_000,
        verb: "update".to_string(),
        from: Some("1.0.0".to_string()),
        to: Some("1.1.0".to_string()),
        until: (phase == Phase::Probation).then_some(2_000),
        reach: None,
        strikes: 0,
        daemon_start: None,
        container_start_ticks: None,
        daemon_restarts: 0,
        alive,
        live: false,
    };
    record::write_before("abc", &before).unwrap();
    record::write(
        "abc",
        &ChannelRecord {
            current_version: Some("1.1.0".to_string()),
            swap: Some(swap),
            ..before
        },
    )
    .unwrap();
    world
}

/// What docker says of the two containers: there, or not.
fn stands(world: &World, live: bool, parked: bool) {
    let docker = &world.docker;
    for (name, there) in [(BOX, live), (PARKED, parked)] {
        docker.on(&asked_of(name), presence(name, there));
    }
    for verb in ["ps -a", "rm", "rename", "start", "rmi"] {
        docker.said(verb, "");
    }
    docker.said(&format!("exec {BOX} curl -sf -m 35"), r#"{"ready":true}"#);
}

/// The whole call: the parked container's name begins with the other's, and the longer words win.
fn asked_of(name: &str) -> String {
    format!("container inspect --format {{{{.Name}}}} {name}")
}

fn presence(name: &str, there: bool) -> Reply {
    if there {
        Reply::Said(format!("/{name}\n"))
    } else {
        Reply::Refused(NO_SUCH.to_string())
    }
}

/// The calls that change a container, in their order.
fn changing(world: &World) -> Vec<String> {
    world
        .docker
        .ran()
        .into_iter()
        .filter(|ran| {
            ["rm ", "rename ", "start ", "stop ", "run "]
                .iter()
                .any(|verb| ran.starts_with(verb))
        })
        .collect()
}

fn kept() -> ChannelRecord {
    record::read("abc").unwrap()
}

fn has_a_way_back() -> bool {
    record::read_before("abc").unwrap().is_some()
}

#[test]
fn a_swap_that_died_with_nothing_in_its_place_is_undone_from_what_is_parked() {
    let world = swapping(Phase::Cutover, None);
    stands(&world, false, true);
    assert_eq!(watch_one("abc").unwrap().action, "restored");
    assert_eq!(
        changing(&world),
        [
            format!("rm -f {BOX}"),
            format!("rename {PARKED} {BOX}"),
            format!("start {BOX}"),
        ]
    );
    let record = kept();
    assert_eq!(record.swap, None);
    assert_eq!(record.current_version.as_deref(), Some("1.0.0"));
    // The version given up on is remembered, so no background run brings it back.
    assert_eq!(record.rolled_back_from.as_deref(), Some("1.1.0"));
    assert!(!has_a_way_back());
}

#[test]
fn a_live_update_whose_marker_cannot_be_read_is_not_judged_by_it() {
    let world = swapping(Phase::Cutover, None);
    stands(&world, true, false);
    let mut record = kept();
    record.swap.as_mut().unwrap().live = true;
    record::write("abc", &record).unwrap();
    let marker = format!("cp {BOX}:");
    world.docker.refused(&marker, "the engine is busy");
    let report = watch_one("abc").unwrap();
    assert_eq!(report.action, "watching");
    assert_eq!(changing(&world), [""; 0]);
    assert!(kept().swap.is_some() && has_a_way_back());
    // Docker's own word that there is none: the files were not put in place.
    world.docker.refused(&marker, "Could not find the file");
    assert_eq!(watch_one("abc").unwrap().action, "restored");
    assert_eq!(kept().swap, None);
}

#[test]
fn a_swap_whose_ic_still_beats_is_left_to_it_and_one_dated_far_ahead_is_not() {
    let day = 24 * 60 * 60 * 1000;
    for (alive, action) in [(now_ms(), "busy"), (now_ms() + 2 * day, "restored")] {
        let world = swapping(Phase::Cutover, Some(alive));
        stands(&world, false, true);
        assert_eq!(watch_one("abc").unwrap().action, action);
        assert_eq!(changing(&world).is_empty(), action == "busy");
        assert_eq!(kept().swap.is_some(), action == "busy");
    }
}

#[test]
fn a_container_stopped_and_never_set_aside_is_started_again() {
    let world = swapping(Phase::Cutover, None);
    stands(&world, true, false);
    world
        .docker
        .said("inspect --format {{.State.Running}}", "false\n");
    assert_eq!(watch_one("abc").unwrap().action, "restored");
    assert_eq!(changing(&world), [format!("start {BOX}")]);
    assert_eq!(kept().current_version.as_deref(), Some("1.0.0"));
}

#[test]
fn an_engine_that_does_not_answer_has_nothing_undone_on_it_in_either_phase() {
    for phase in [Phase::Cutover, Phase::Probation] {
        let world = swapping(phase, None);
        world
            .docker
            .refused("", "Cannot connect to the Docker daemon");
        let stood = kept();
        let seen = watch_one("abc").unwrap();
        assert_eq!(seen.action, "watching");
        assert!(seen
            .reason
            .is_some_and(|why| why.contains("docker did not answer")));
        assert!(changing(&world).is_empty());
        assert_eq!(kept(), stood);
        assert!(has_a_way_back());
    }
}

#[test]
fn a_new_version_gone_from_one_read_and_back_in_the_next_is_not_rolled_back() {
    let world = swapping(Phase::Probation, None);
    stands(&world, true, true);
    // Gone for the look itself, there again when that is confirmed.
    world.docker.in_turn(
        &asked_of(BOX),
        &[
            presence(BOX, false),
            presence(BOX, false),
            presence(BOX, true),
        ],
    );
    assert_eq!(watch_one("abc").unwrap().action, "watching");
    assert!(changing(&world).is_empty());
}

#[test]
fn a_parked_container_that_cannot_take_its_name_back_stays_the_way_back() {
    let world = swapping(Phase::Probation, None);
    stands(&world, false, true);
    world
        .docker
        .refused(&format!("rename {PARKED}"), "the engine is busy");
    let why = watch_one("abc").expect_err("it is not back").0;
    assert!(why.contains("the next round tries again"), "{why}");
    assert_eq!(
        changing(&world),
        [format!("rm -f {BOX}"), format!("rename {PARKED} {BOX}")]
    );
    // The record still says what to go back from, and to.
    assert!(kept().swap.is_some());
    assert!(has_a_way_back());
}

#[test]
fn a_sandbox_put_back_and_not_started_is_started_by_the_next_round() {
    let world = swapping(Phase::Probation, None);
    stands(&world, false, true);
    let start = format!("start {BOX}");
    world.docker.refused(&start, "no such luck");
    let why = watch_one("abc").expect_err("it is not up").0;
    assert!(why.contains("docker did not start it"), "{why}");
    assert_eq!(kept().swap.unwrap().phase, Phase::Cutover);

    // It is found stopped under its own name, and docker does not start it on the first of two rounds.
    stands(&world, true, false);
    world
        .docker
        .said("inspect --format {{.State.Running}}", "false\n");
    world.docker.refused(&start, "no such luck");
    assert_eq!(watch_one("abc").unwrap().action, "watching");
    world.docker.said(&start, "");
    // The round that died going back from a version that failed is said as that, not as an update cut off.
    assert_eq!(watch_one("abc").unwrap().action, "rolled-back");
    let record = kept();
    assert_eq!(record.swap, None);
    assert_eq!(record.current_version.as_deref(), Some("1.0.0"));
    assert_eq!(record.rolled_back_from.as_deref(), Some("1.1.0"));
}
