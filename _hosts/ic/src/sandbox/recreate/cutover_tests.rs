//! From the old container to the new one, and back when the new one does not come up.

use super::*;
use crate::world::{log, Reply, World};

const BOX: &str = "intentic-sandbox-abc";
const PARKED: &str = "intentic-sandbox-abc.previous";
const UP: &str = r#"{"ready":true}"#;
const LAUNCH: &str = "run -d --name intentic-sandbox-abc ghcr.io/intentic/sandbox:stable";

/// A docker that does everything it is asked, but for what a test answers in more words.
fn willing() -> World {
    let world = World::new();
    for verb in ["rm", "stop", "rename", "start", "run -d"] {
        world.docker.said(verb, "");
    }
    world
}

fn asked_for_health() -> String {
    format!("exec {BOX} curl -sf -m 35")
}

fn cut(bare: &dyn Fn() -> Result<Vec<String>>) -> Cut {
    let argv: Vec<String> = LAUNCH.split(' ').map(str::to_string).collect();
    Cutover {
        slug: "abc",
        container: BOX,
        parked: PARKED,
        argv: &argv,
        bare,
        log: &log(),
    }
    .put_new()
}

fn no_second_line() -> Result<Vec<String>> {
    bail!("the image answered no second run line")
}

/// The calls that change a container, in their order.
fn changing(world: &World) -> Vec<String> {
    world
        .docker
        .ran()
        .into_iter()
        .filter(|ran| {
            ["rm ", "stop ", "rename ", "start ", "run -d "]
                .iter()
                .any(|verb| ran.starts_with(verb))
        })
        .collect()
}

/// What the record said before the swap.
fn stood() -> ChannelRecord {
    ChannelRecord {
        channel: Some("stable".to_string()),
        current_version: Some("1.0.0".to_string()),
        staged: Some("ghcr.io/intentic/sandbox:stable".to_string()),
        report_key: Some("k".to_string()),
        ..ChannelRecord::default()
    }
}

fn cutover() -> Swap {
    Swap {
        phase: record::Phase::Cutover,
        at: 1_000,
        verb: "update".to_string(),
        from: Some("1.0.0".to_string()),
        to: Some("1.1.0".to_string()),
        until: None,
        reach: None,
        strikes: 0,
        daemon_start: None,
        container_start_ticks: None,
        daemon_restarts: 0,
        alive: None,
        live: false,
    }
}

/// The record as a swap leaves it at its cutover, and the one from before it beside it.
fn at_the_cutover() {
    record::write_before("abc", &stood()).unwrap();
    let during = ChannelRecord {
        staged: None,
        current_version: Some("1.1.0".to_string()),
        swap: Some(cutover()),
        ..stood()
    };
    record::write("abc", &during).unwrap();
}

fn restored() -> Restored {
    restore_parked(
        BOX,
        PARKED,
        "abc",
        &stood(),
        &cutover(),
        "it never answered",
        &log(),
    )
}

#[test]
fn the_old_container_is_parked_before_the_new_one_starts_and_only_a_ready_one_has_taken() {
    let world = willing();
    world.docker.said(&asked_for_health(), UP);
    assert_eq!(cut(&no_second_line), Cut::Took);
    assert_eq!(
        changing(&world),
        [
            format!("rm -f {PARKED}"),
            format!("stop {BOX}"),
            format!("rename {BOX} {PARKED}"),
            LAUNCH.to_string(),
        ]
    );
}

#[test]
fn a_container_that_could_not_be_stopped_is_never_replaced() {
    // Still running, or docker does not say.
    for state in [
        Reply::Said("true\n".to_string()),
        Reply::Refused("the engine is busy".to_string()),
    ] {
        let world = willing();
        world
            .docker
            .refused(&format!("stop {BOX}"), "the engine is busy");
        world.docker.on("container inspect", state);
        let Cut::Kept(said) = cut(&no_second_line) else {
            panic!("it was replaced");
        };
        assert!(
            said.contains(
                "could not be stopped for the swap (docker stop failed: the engine is busy)"
            ),
            "{said}"
        );
        assert_eq!(
            changing(&world),
            [format!("rm -f {PARKED}"), format!("stop {BOX}")]
        );
    }
}

#[test]
fn a_stop_that_failed_on_a_container_that_is_down_is_no_reason_to_stay() {
    let world = willing();
    world
        .docker
        .refused(&format!("stop {BOX}"), "it was gone already");
    world.docker.said("container inspect", "false\n");
    world.docker.said(&asked_for_health(), UP);
    assert_eq!(cut(&no_second_line), Cut::Took);
}

#[test]
fn a_container_that_could_not_be_set_aside_is_started_again_and_what_became_of_it_is_said() {
    let not_started = format!(
        "could not be started again (docker start failed: no such luck): docker start {BOX}"
    );
    for (starts, said_so) in [
        (true, "it was started again as it was"),
        (false, not_started.as_str()),
    ] {
        let world = willing();
        world
            .docker
            .refused(&format!("rename {BOX}"), "name in use");
        if !starts {
            world
                .docker
                .refused(&format!("start {BOX}"), "no such luck");
        }
        let Cut::Kept(said) = cut(&no_second_line) else {
            panic!("it was replaced");
        };
        assert!(said.contains(said_so), "{said}");
        assert_eq!(
            changing(&world),
            [
                format!("rm -f {PARKED}"),
                format!("stop {BOX}"),
                format!("rename {BOX} {PARKED}"),
                format!("start {BOX}"),
            ]
        );
    }
}

#[test]
fn a_port_the_stopped_container_still_holds_is_waited_out_and_any_other_refusal_is_not() {
    let held =
        || Reply::Refused("Bind for 127.0.0.1:29293 failed: port is already allocated".to_string());
    let world = willing();
    world.docker.in_turn(
        "run -d --name",
        &[held(), held(), Reply::Said("id".to_string())],
    );
    world.docker.said(&asked_for_health(), UP);
    assert_eq!(cut(&no_second_line), Cut::Took);
    let away = format!("rm -f {BOX}");
    assert_eq!(
        changing(&world)[3..],
        [LAUNCH, &away, LAUNCH, &away, LAUNCH]
    );

    let world = willing();
    world.docker.refused("run -d --name", "no such runtime");
    assert!(matches!(cut(&no_second_line), Cut::Failed { .. }));
    assert_eq!(changing(&world)[3..], [LAUNCH, &away]);
}

#[test]
fn a_failed_swap_puts_the_container_the_record_and_what_was_staged_back() {
    let world = willing();
    at_the_cutover();
    world
        .docker
        .said("container inspect", format!("/{PARKED}\n"));
    world.docker.said(&asked_for_health(), UP);
    assert_eq!(restored(), Restored::Answering);
    assert_eq!(
        changing(&world),
        [
            format!("rm -f {BOX}"),
            format!("rename {PARKED} {BOX}"),
            format!("start {BOX}"),
        ]
    );
    let after = record::read("abc").unwrap();
    assert_eq!(after.swap, None);
    assert_eq!(after.staged, stood().staged);
    assert_eq!(after.report_key, stood().report_key);
    assert!(record::read_before("abc").unwrap().is_none());
}

#[test]
fn a_container_docker_would_not_start_keeps_the_record_at_the_cutover_for_the_watch_to_start_it() {
    let world = willing();
    at_the_cutover();
    world
        .docker
        .said("container inspect", format!("/{PARKED}\n"));
    world
        .docker
        .refused(&format!("start {BOX}"), "no such luck");
    let Restored::Down(why) = restored() else {
        panic!("it is not down");
    };
    assert!(
        why.starts_with("docker did not start it (docker start failed: no such luck)"),
        "{why}"
    );
    assert_eq!(record::read("abc").unwrap().swap, Some(cutover()));
    assert!(record::read_before("abc").unwrap().is_some());
}

#[test]
fn while_the_parked_container_is_not_back_the_record_keeps_naming_the_cutover() {
    // Docker does not say whether it is there, or does not give it its name back: the watch finds it by the record.
    for silent in [true, false] {
        let world = willing();
        at_the_cutover();
        if silent {
            world
                .docker
                .refused("container inspect", "the engine is busy");
        } else {
            world
                .docker
                .said("container inspect", format!("/{PARKED}\n"));
            world
                .docker
                .refused(&format!("rename {PARKED}"), "the engine is busy");
        }
        assert_eq!(restored(), Restored::NotPut);
        assert_eq!(record::read("abc").unwrap().swap, Some(cutover()));
        let before = record::read_before("abc").unwrap().expect("the way back");
        assert_eq!(before.staged, stood().staged);
        assert!(!changing(&world).contains(&format!("start {BOX}")));
        if silent {
            assert!(changing(&world).is_empty());
        }
    }
}

#[test]
fn a_swap_keeps_the_owners_network_rules_and_the_report_key() {
    let saved = ChannelRecord {
        egress: Some(crate::sandbox::egress::policy::Policy {
            profile: crate::sandbox::egress::policy::Profile::InternetOnly,
            allow: Vec::new(),
        }),
        held: true,
        ..stood()
    };
    let kept = outliving(&saved);
    assert!(kept.egress.is_some());
    assert_eq!(kept.egress, saved.egress);
    assert_eq!(kept.report_key, saved.report_key);
    // What only the container it replaces was.
    assert_eq!((kept.held, kept.staged, kept.channel), (false, None, None));
}
