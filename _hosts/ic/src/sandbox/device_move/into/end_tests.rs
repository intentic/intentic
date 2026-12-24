use std::net::{TcpListener, TcpStream};

use super::super::tests::plan;
use super::super::{attempt_of, begin, Manifest, PlanVolume, VERSION};
use super::*;
use crate::world::{Reply, World};

/* HOW A MOVE ENDS ON THE TARGET, over a scripted docker: what stops it before anything is made, and what the source is
told once it did not work. The source starts its copy again on the word that it failed, so that word may only come when
nothing of the sandbox can run here. */

/// A stopped sandbox without volumes or keys.
fn bare(slug: &str) -> Plan {
    Plan {
        slug: slug.into(),
        volumes: Vec::new(),
        key_id: None,
        running: false,
        reachable: false,
        ..plan()
    }
}

/// A computer that has the image and nothing of the sandbox.
fn empty_computer() -> World {
    let world = World::new();
    let docker = &world.docker;
    for words in ["version", "rm", "volume rm", "network"] {
        docker.said(words, "");
    }
    docker.refused("inspect", "Error: No such object: x");
    docker.refused("container inspect", "Error: No such container: x");
    docker.said("image inspect", "[]");
    world
}

fn manifest(plan: &Plan, inspect: Value) -> Vec<u8> {
    let manifest = Manifest {
        v: VERSION,
        move_id: "m1".into(),
        plan: plan.clone(),
        inspect,
        record: None,
        warm: None,
    };
    serde_json::to_vec(&manifest).unwrap()
}

/// What the target makes of a stream, and what the source hears of it: the verdict, or none when the connection ends
/// without one. `on_word` runs on the source's side the moment it hears.
fn ends(
    plan: &Plan,
    sends: impl FnOnce(&mut TcpStream, &mut Session) + Send,
    on_word: impl FnOnce() + Send,
) -> (Settled, Option<Value>) {
    begin("m1", &plan.slug, "target").unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let at = listener.local_addr().unwrap();
    let (mut theirs, mut ours) = wire::pair("m1");
    let log = crate::world::log();
    std::thread::scope(|scope| {
        let source = scope.spawn(move || {
            let mut stream = TcpStream::connect(at).unwrap();
            sends(&mut stream, &mut theirs);
            let heard = theirs.receive.next(&mut stream).ok()?;
            on_word();
            assert_eq!(heard.0, Kind::Verdict);
            Some(serde_json::from_slice(&heard.1).unwrap())
        });
        let (mut connection, _) = listener.accept().unwrap();
        let mut hands = DockerHands {
            move_id: "m1".into(),
            plan,
            on: here_target(),
            kept: None,
            fresh_nix: false,
            staging: arrival::staging("m1"),
        };
        let settled = settle(&mut connection, &mut ours, &mut hands, Manager::Ic, &log);
        drop(connection);
        (settled, source.join().unwrap())
    })
}

/// The whole stream of a sandbox without volumes.
fn all_of(plan: &Plan) -> impl FnOnce(&mut TcpStream, &mut Session) + Send {
    let first = manifest(plan, json!({ "Config": { "Env": [], "Labels": {} } }));
    move |stream, session| {
        session.send.send(stream, Kind::Manifest, &first).unwrap();
        session.send.end(stream).unwrap();
    }
}

fn reason(heard: Option<Value>) -> String {
    let heard = heard.expect("a verdict");
    assert_eq!(heard["ok"], false);
    heard["reason"].as_str().unwrap().to_string()
}

#[test]
fn the_source_hears_that_it_failed_once_the_container_is_gone() {
    let world = empty_computer();
    world.docker.refused("create", "no space left on device");
    world.docker.on(
        "rm -f intentic-sandbox-c1",
        Reply::Runs("sleep 0.3; touch \"$root/gone\"".into()),
    );
    let gone = world.docker.root().join("gone");
    let plan = bare("c1");
    let (settled, heard) = ends(&plan, all_of(&plan), || assert!(gone.exists()));
    assert!(reason(heard).contains("no space left"));
    assert_eq!((settled.left, settled.in_doubt), (None, false));
    assert_eq!(attempt_of("m1"), None);
}

#[test]
fn an_engine_whose_clock_is_ahead_does_not_keep_the_container_of_a_failed_move() {
    let world = empty_computer();
    world.docker.refused("create", "no space left on device");
    world.docker.said(
        "inspect --format {{.Created}} intentic-sandbox-c0",
        "2099-01-01T00:00:00Z\n",
    );
    let plan = bare("c0");
    let (_, heard) = ends(&plan, all_of(&plan), || ());
    assert!(reason(heard).contains("no space left"));
    assert_eq!(
        world.docker.ran_with("rm -f intentic-sandbox-c0").len(),
        2,
        "the container and the one an update would set aside"
    );
}

#[test]
fn the_source_hears_nothing_while_the_container_may_run_here() {
    let world = empty_computer();
    world.docker.refused("create", "the engine is restarting");
    world.docker.refused(
        "rm",
        "dial unix /var/run/docker.sock: connect: no such file or directory",
    );
    let plan = bare("c2");
    let (settled, heard) = ends(&plan, all_of(&plan), || ());
    assert_eq!(heard, None);
    assert!(settled.in_doubt);
    assert!(settled.left.unwrap().contains("was not told"));
    // The next run of ic's takes it away.
    let left = attempt_of("m1").unwrap();
    assert!(left.containers.contains(&container_of("c2")), "{left:?}");
}

#[test]
fn a_volume_that_would_not_go_keeps_no_word_from_the_source() {
    let world = empty_computer();
    world.docker.said("volume create", "");
    world
        .docker
        .on("run", Reply::Runs("cat > /dev/null".into()));
    world.docker.refused("volume rm", "volume is in use");
    let mut plan = bare("c3");
    plan.volumes.push(PlanVolume {
        name: "intentic-work-c3".into(),
        destination: "/work".into(),
        docker_data: false,
        bytes: 1,
        labels: Default::default(),
    });
    let first = manifest(&plan, json!({}));
    let (settled, heard) = ends(
        &plan,
        |stream, session| {
            session.send.send(stream, Kind::Manifest, &first).unwrap();
            let begin = json!({ "kind": "volume", "name": "intentic-work-c3" }).to_string();
            session
                .send
                .send(stream, Kind::Begin, begin.as_bytes())
                .unwrap();
            // The source gives up inside the volume.
            session.send.end(stream).unwrap();
        },
        || (),
    );
    assert!(reason(heard).contains("ended inside a section"));
    assert!(!settled.in_doubt);
    assert!(settled.left.is_some());
    assert_eq!(attempt_of("m1").unwrap().volumes, ["intentic-work-c3"]);
}

#[test]
fn a_sandbox_whose_key_did_not_come_along_is_not_made() {
    let world = empty_computer();
    let mut plan = bare("c4");
    plan.key_id = Some("abc".into());
    let (_, heard) = ends(&plan, all_of(&plan), || ());
    assert!(reason(heard).contains("at-rest key"));
    assert!(world.docker.ran_with("create").is_empty());
}

#[test]
fn a_stream_that_mounts_another_volume_than_the_plan_said_is_refused() {
    let world = empty_computer();
    let plan = bare("c5");
    let first = manifest(
        &plan,
        json!({ "Mounts": [{ "Type": "volume", "Name": "intentic-work-other", "Destination": "/work" }] }),
    );
    let (_, heard) = ends(
        &plan,
        |stream, session| {
            session.send.send(stream, Kind::Manifest, &first).unwrap();
            session.send.end(stream).unwrap();
        },
        || (),
    );
    assert!(reason(heard).contains("volumes changed since the move was planned"));
    assert!(world.docker.ran_with("create").is_empty());
}

#[test]
fn a_docker_that_does_not_answer_is_not_a_computer_without_the_sandbox() {
    let world = empty_computer();
    world
        .docker
        .refused("container inspect", "Cannot connect to the Docker daemon");
    let failed = prepare(&bare("c6"), false, &crate::world::log()).unwrap_err();
    assert!(failed.0.starts_with("could not look for"), "{}", failed.0);
    assert!(world.docker.ran_with("pull").is_empty());
}

#[test]
fn only_the_recipe_that_the_images_tag_names_is_built() {
    let world = empty_computer();
    world
        .docker
        .refused("image inspect img:0123456789ab", "No such image");
    let mut plan = bare("c7");
    plan.image = "img:0123456789ab".into();
    plan.recipe = Some("FROM scratch\nRUN something else\n".into());
    let (carried, _) = prepare(&plan, false, &crate::world::log()).unwrap();
    assert!(carried, "the source sends its own image instead");
    assert!(world.docker.ran_with("build").is_empty());
}

#[test]
fn a_volume_somebody_made_meanwhile_is_not_written_into() {
    let world = empty_computer();
    begin("m1", "c8", "target").unwrap();
    world.docker.said("volume inspect", "[{}]");
    let made = create_volume(
        &here_target(),
        "m1",
        "intentic-work-c8",
        &Default::default(),
    );
    assert!(made.unwrap_err().0.contains("was made on this computer"));
    assert!(attempt_of("m1").unwrap().volumes.is_empty());
    assert!(world.docker.ran_with("volume create").is_empty());
}

#[test]
fn the_kept_copy_stays_known_while_its_container_is_there() {
    let world = empty_computer();
    begin("m1", "c9", "target").unwrap();
    let moved = moves::Moved {
        slug: "c9".into(),
        from: moves::DEVICE_FROM.into(),
        to: "z440".into(),
        at: 1,
        containers: vec!["intentic-sandbox-c9.moved".into()],
        volumes: vec!["intentic-work-c9".into()],
        images: Vec::new(),
        remove_after: u64::MAX,
        removed: false,
        move_id: Some("m0".into()),
        name: None,
        bytes: None,
    };
    moves::update_journal(|journal| journal.moved.push(moved.clone())).unwrap();
    world.docker.refused(
        "rm -f intentic-sandbox-c9.moved",
        "the engine is restarting",
    );
    let plan = bare("c9");
    let mut hands = DockerHands {
        move_id: "m1".into(),
        plan: &plan,
        on: here_target(),
        kept: Some((
            moved,
            BaseOffer {
                move_id: "m0".into(),
                volumes: vec!["intentic-work-c9".into()],
            },
        )),
        fresh_nix: false,
        staging: arrival::staging("m1"),
    };
    assert!(hands.take_kept(&[]).is_err());
    assert!(!moves::load_journal().moved[0].removed);
    assert!(world.docker.ran_with("volume rm").is_empty());
}
