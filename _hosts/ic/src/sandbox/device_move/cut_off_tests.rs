use std::net::{TcpListener, TcpStream};

use serde_json::json;

use super::out::{self, OutArgs};
use super::wire::{self, Keys, Kind, Role, Session};
use super::*;
use crate::world::{Reply, World};

/* A MOVE THAT IS CUT OFF, over a scripted docker: what its journal says at each step, and what the next run of ic's makes
of that. */

const HOUR: u64 = 60 * 60 * 1000;

fn attempt(slug: &str, role: &str) -> Attempt {
    Attempt {
        move_id: "m1".into(),
        slug: slug.into(),
        role: role.into(),
        ..Attempt::default()
    }
}

/// A computer on which a move was cut off an hour ago. Its docker knows no container and does what it is told.
fn cut_off(mut left: Attempt) -> World {
    let world = World::new();
    left.started = now_ms() - 2 * HOUR;
    left.heartbeat = now_ms() - HOUR;
    let journal = Journal {
        attempts: vec![left],
    };
    std::fs::write(journal_path(), serde_json::to_string(&journal).unwrap()).unwrap();
    for words in ["rm", "volume rm", "stop", "rename", "version", "start"] {
        world.docker.said(words, "");
    }
    world.docker.refused("inspect", "Error: No such object: x");
    world
        .docker
        .refused("container inspect", "Error: No such container: x");
    world.docker.refused("cp", MISSING);
    world
}

const MISSING: &str =
    "Error response from daemon: Could not find the file /history/.ic/x in container";

/// What docker was told to remove, less the helpers a dead run may have left.
fn removed(world: &World) -> Vec<String> {
    world
        .docker
        .ran()
        .into_iter()
        .filter(|line| line.contains("rm ") && !line.contains("intentic-move-"))
        .collect()
}

#[test]
fn what_a_targets_dead_run_made_is_removed_the_last_first_and_its_entry_with_it() {
    let key = tempfile::NamedTempFile::new().unwrap();
    let (_, key) = key.keep().unwrap();
    let world = cut_off(Attempt {
        volumes: vec!["work".into(), "history".into()],
        containers: vec![
            "intentic-sandbox-a1".into(),
            "intentic-sandbox-a1.next".into(),
        ],
        files: vec![key.to_string_lossy().into()],
        ..attempt("a1", "target")
    });
    recover();
    assert_eq!(load(), Journal::default());
    assert!(!key.exists());
    assert_eq!(
        removed(&world),
        [
            "rm -f intentic-sandbox-a1.next",
            "rm -f intentic-sandbox-a1",
            "volume rm -f work",
            "volume rm -f history",
        ]
    );
    // A helper still writing holds a volume, so it goes before that.
    assert!(
        world.docker.ran_with("rm -f intentic-move-a1-look")[0].contains("intentic-move-a1-write")
    );
}

#[test]
fn what_does_not_go_stays_written_down_for_the_next_time() {
    let world = cut_off(Attempt {
        volumes: vec!["work".into(), "history".into()],
        containers: vec!["intentic-sandbox-a2".into()],
        ..attempt("a2", "target")
    });
    let docker = &world.docker;
    // A docker that is not there says "no such file", which is no word about the container.
    docker.refused(
        "rm",
        "dial unix /var/run/docker.sock: connect: no such file or directory",
    );
    docker.refused("volume rm -f work", "volume is in use");
    docker.refused("volume rm -f history", "Error: No such volume: history");
    recover();
    let left = attempt_of("m1").expect("it is still written down");
    assert_eq!(left.containers, ["intentic-sandbox-a2"]);
    assert_eq!(left.volumes, ["work"]);

    let mut left = left;
    left.heartbeat = now_ms() - HOUR;
    let journal = Journal {
        attempts: vec![left],
    };
    std::fs::write(journal_path(), serde_json::to_string(&journal).unwrap()).unwrap();
    docker.said("rm", "");
    docker.said("volume rm -f work", "");
    recover();
    assert_eq!(load(), Journal::default());
}

#[test]
fn a_sandbox_that_somebody_set_up_since_under_the_same_name_is_not_the_moves_to_remove() {
    let world = cut_off(Attempt {
        volumes: vec!["work".into()],
        containers: vec!["intentic-sandbox-a3".into()],
        ..attempt("a3", "target")
    });
    world.docker.said(
        "inspect --format {{.Created}} intentic-sandbox-a3",
        "2099-01-01T00:00:00Z\n",
    );
    recover();
    assert_eq!(load(), Journal::default());
    assert!(removed(&world).is_empty(), "{:?}", removed(&world));
}

#[test]
fn a_target_that_was_cut_off_after_the_sandbox_came_up_keeps_it() {
    let made = |arrived| Attempt {
        volumes: vec!["work".into()],
        containers: vec!["intentic-sandbox-a4".into()],
        arrived,
        ..attempt("a4", "target")
    };
    let world = cut_off(made(true));
    // The daemon handed the takeover in, and was not told to stand by.
    world.docker.said(
        "inspect --format {{.State.Running}} intentic-sandbox-a4",
        "true\n",
    );
    recover();
    assert_eq!(load(), Journal::default());
    assert!(removed(&world).is_empty(), "{:?}", removed(&world));
    // One whose daemon has not been accepted yet is not known to be the one in use: the source starts its own again.
    let world = cut_off(made(true));
    world.docker.said(
        "inspect --format {{.State.Running}} intentic-sandbox-a4",
        "true\n",
    );
    world.docker.copies(
        &format!("cp intentic-sandbox-a4:{}", takeover::MARKER_PATH),
        r#"{"v":1}"#,
    );
    recover();
    assert_eq!(
        removed(&world),
        ["rm -f intentic-sandbox-a4", "volume rm -f work"]
    );
}

#[test]
fn a_source_that_heard_that_the_sandbox_is_up_there_sets_its_copy_aside() {
    let world = cut_off(Attempt {
        stopped: true,
        was_running: true,
        awaiting_verdict: true,
        to: Some("z440".into()),
        held: Some(7),
        ..attempt("a5", "source")
    });
    let docker = &world.docker;
    docker.said(
        "container inspect --format {{.Name}} intentic-sandbox-a5",
        "/intentic-sandbox-a5\n",
    );
    docker.said(
        "container inspect --format {{json .Mounts}} intentic-sandbox-a5.moved",
        r#"[{"Type":"volume","Name":"intentic-work-a5","Destination":"/work"}]"#,
    );
    recover();
    assert_eq!(load(), Journal::default());
    assert!(
        docker.ran_with("start").is_empty(),
        "it runs on the other computer"
    );
    let kept = moves::load_journal().moved;
    assert_eq!(kept.len(), 1);
    assert_eq!(
        (
            kept[0].to.as_str(),
            kept[0].bytes,
            kept[0].move_id.as_deref()
        ),
        ("z440", Some(7), Some("m1"))
    );
    assert_eq!(kept[0].containers, ["intentic-sandbox-a5.moved"]);
    assert_eq!(kept[0].volumes, ["intentic-work-a5"]);
}

#[test]
fn a_copy_that_was_set_aside_before_the_run_died_is_recorded_all_the_same() {
    let world = cut_off(Attempt {
        to: Some("z440".into()),
        ..attempt("a6", "source")
    });
    world.docker.said(
        "container inspect --format {{.Name}} intentic-sandbox-a6.moved",
        "/intentic-sandbox-a6.moved\n",
    );
    world.docker.said(
        "container inspect --format {{json .Mounts}} intentic-sandbox-a6.moved",
        "[]",
    );
    recover();
    assert_eq!(
        moves::load_journal().moved[0].containers,
        ["intentic-sandbox-a6.moved"]
    );
    assert!(world.docker.ran_with("rename").is_empty());
}

#[test]
fn a_source_that_never_heard_stays_stopped_and_takes_the_sandbox_over_when_it_is_started() {
    let world = cut_off(Attempt {
        stopped: true,
        was_running: true,
        awaiting_verdict: true,
        ..attempt("a7", "source")
    });
    world.docker.said("cp", "");
    world.docker.refused(
        &format!("cp intentic-sandbox-a7:{}", takeover::STANDBY_PATH),
        MISSING,
    );
    recover();
    assert_eq!(load(), Journal::default());
    assert!(world.docker.ran_with("start").is_empty());
    let marked = |world: &World| {
        world
            .docker
            .ran()
            .iter()
            .any(|line| line.ends_with(" intentic-sandbox-a7:/history"))
    };
    assert!(marked(&world), "{:?}", world.docker.ran());
    // One that was on standby before the move stays so.
    world.docker.forget();
    world.docker.copies(
        &format!("cp intentic-sandbox-a7:{}", takeover::STANDBY_PATH),
        r#"{"v":1}"#,
    );
    take_back("a7");
    assert!(!marked(&world), "{:?}", world.docker.ran());
}

#[test]
fn a_move_another_ic_holds_the_sandbox_of_is_not_settled() {
    let world = cut_off(Attempt {
        containers: vec!["intentic-sandbox-a8".into()],
        ..attempt("a8", "target")
    });
    let locks = world.home().join("locks");
    std::fs::create_dir_all(&locks).unwrap();
    let theirs = std::fs::File::create(locks.join("sandbox-a8.lock")).unwrap();
    theirs.lock().unwrap();
    recover();
    assert!(attempt_of("m1").is_some());
    assert!(removed(&world).is_empty());
}

#[test]
fn a_late_beat_does_not_open_a_closed_move_again() {
    let _world = World::new();
    begin("m1", "a9", "source").unwrap();
    assert_eq!(attempt_of("m1").unwrap().pid, Some(std::process::id()));
    finish("m1").unwrap();
    update("m1", |_| {}).unwrap();
    assert_eq!(load(), Journal::default());
}

/* ——— The source, with a target that a test plays. ——— */

/// A stopped sandbox without volumes, and a docker that can set it aside.
fn a_stopped_sandbox(slug: &str) -> World {
    let world = World::new();
    let docker = &world.docker;
    let container = container_of(slug);
    docker.refused("", "Error: No such container: x");
    for words in ["rm", "volume rm", "stop", "rename", "version"] {
        docker.said(words, "");
    }
    docker.refused("cp", MISSING);
    docker.said(
        &format!("container inspect --format {{{{.Name}}}} {container}"),
        format!("/{container}\n"),
    );
    docker.said(
        &format!("container inspect --format {{{{.State.Running}}}} {container}"),
        "false\n",
    );
    docker.said(
        &format!("container inspect --format {{{{json .Mounts}}}} {container}.moved"),
        "[]",
    );
    docker.said(
        &format!("inspect {container}"),
        json!([{
            "Image": "sha256:i",
            "Config": { "Env": ["PATH=/bin", "SANDBOX_IMAGE=img:1", "SANDBOX_RUNTIME=--privileged"] },
            "Mounts": [],
            "State": { "Running": false }
        }])
        .to_string(),
    );
    docker.said(
        "image inspect --format {{json .Config.Env}} sha256:i",
        r#"["PATH=/bin","SANDBOX_RUNTIME=--privileged"]"#,
    );
    docker.said("image inspect --format {{json .RepoDigests}}", "[]");
    docker.said("info --format {{.Architecture}}", "x86_64");
    world
}

/// Moves `slug` to a target that is ready and then does `then`. Answers how the move ended here.
fn move_to(
    slug: &str,
    ready: Value,
    then: impl FnOnce(&mut TcpStream, &mut Session) + Send,
) -> Result<()> {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let args = OutArgs {
        slug: slug.into(),
        move_id: "m1".into(),
        plan_only: false,
        peer: None,
        connect: vec![listener.local_addr().unwrap().to_string()],
        listen: false,
        when_idle: false,
    };
    let keys = Keys::generate().unwrap();
    let target = keys.public;
    let log = crate::world::log();
    std::thread::scope(|scope| {
        scope.spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let theirs = wire::read_hello(&mut stream, Role::Target, "m1").unwrap();
            let (hello, mut session) = wire::answer(&keys, &theirs, &theirs.public, "m1").unwrap();
            wire::send_hello(&mut stream, &hello).unwrap();
            session
                .send
                .send(&mut stream, Kind::Ack, ready.to_string().as_bytes())
                .unwrap();
            then(&mut stream, &mut session);
        });
        out::send(&args, &target, &log)
    })
}

/// Reads the stream to its end, and answers its manifests.
fn whole(stream: &mut TcpStream, session: &mut Session) -> Vec<Manifest> {
    let mut manifests = Vec::new();
    loop {
        match session.receive.next(stream).expect("the whole stream") {
            (Kind::End, _) => return manifests,
            (Kind::Manifest, text) => manifests.push(serde_json::from_slice(&text).unwrap()),
            _ => {}
        }
    }
}

fn say_verdict(stream: &mut TcpStream, session: &mut Session, verdict: Value) {
    session
        .send
        .send(stream, Kind::Verdict, verdict.to_string().as_bytes())
        .unwrap();
    let _ = session.receive.next(stream);
}

const WARM: &str = r#"{ "ready": true, "warm": 1 }"#;

#[test]
fn each_step_is_written_down_before_it_is_taken() {
    let world = a_stopped_sandbox("b1");
    let journal = journal_path();
    world.docker.on(
        "rename",
        Reply::Runs(format!("cp '{}' \"$root/at-rename\"", journal.display())),
    );
    let read = |path: &std::path::Path| -> Attempt {
        let text = std::fs::read_to_string(path).unwrap();
        serde_json::from_str::<Journal>(&text)
            .unwrap()
            .attempts
            .remove(0)
    };
    move_to(
        "b1",
        serde_json::from_str(WARM).unwrap(),
        |stream, session| {
            let manifests = whole(stream, session);
            // From here on the sandbox may come up there, whatever becomes of the source.
            assert!(read(&journal).awaiting_verdict);
            // What its image says is not this computer's word.
            assert_eq!(
                manifests[0].inspect["Config"]["Env"],
                json!(["SANDBOX_IMAGE=img:1"])
            );
            say_verdict(stream, session, json!({ "ok": true, "host": "z440" }));
        },
    )
    .unwrap();
    let renaming = read(&world.docker.root().join("at-rename"));
    assert_eq!(renaming.to.as_deref(), Some("z440"));
    assert_eq!(load(), Journal::default());
    assert_eq!(
        moves::load_journal().moved[0].containers,
        ["intentic-sandbox-b1.moved"]
    );
}

#[test]
fn a_copy_that_could_not_be_set_aside_is_not_forgotten() {
    let world = a_stopped_sandbox("b2");
    world.docker.refused("rename", "the engine is restarting");
    move_to(
        "b2",
        serde_json::from_str(WARM).unwrap(),
        |stream, session| {
            whole(stream, session);
            say_verdict(stream, session, json!({ "ok": true, "host": "z440" }));
        },
    )
    .unwrap();
    let left = attempt_of("m1").expect("the next run sets it aside");
    assert_eq!(leftover(&left, now_ms(), Some(false)), Leftover::Park);
    assert!(moves::load_journal().moved.is_empty());
}

#[test]
fn a_copy_that_comes_back_after_a_failed_verdict_takes_the_sandbox_over() {
    let world = a_stopped_sandbox("b3");
    world.docker.said("cp", "");
    world.docker.refused(
        &format!("cp intentic-sandbox-b3:{}", takeover::STANDBY_PATH),
        MISSING,
    );
    world.docker.refused("cp intentic-sandbox-b3:/run", MISSING);
    let failed = move_to(
        "b3",
        serde_json::from_str(WARM).unwrap(),
        |stream, session| {
            whole(stream, session);
            say_verdict(
                stream,
                session,
                json!({ "ok": false, "reason": "the disk is full." }),
            );
        },
    )
    .unwrap_err();
    assert_eq!(
        failed.0,
        "b3 was not moved: the disk is full. It is back as it was on this computer."
    );
    let ran = world.docker.ran();
    assert!(
        ran.iter()
            .any(|line| line.ends_with(" intentic-sandbox-b3:/history")),
        "{ran:?}"
    );
    assert_eq!(load(), Journal::default());
}

#[test]
fn a_source_that_never_hears_says_so_and_starts_nothing() {
    let world = a_stopped_sandbox("b4");
    let failed = move_to(
        "b4",
        serde_json::from_str(WARM).unwrap(),
        |stream, session| {
            whole(stream, session);
        },
    )
    .unwrap_err();
    assert!(
        failed
            .0
            .contains("stays stopped here so two copies never run"),
        "{}",
        failed.0
    );
    assert!(world.docker.ran_with("start").is_empty());
    assert!(world.docker.ran_with("rename").is_empty());
    assert_eq!(load(), Journal::default());
}

#[test]
fn a_target_that_gives_up_is_heard_out() {
    let _world = a_stopped_sandbox("b5");
    let failed = move_to(
        "b5",
        json!({ "ready": true, "warm": 1, "needImage": true }),
        |stream, session| {
            let verdict = json!({ "ok": false, "reason": "the disk is full." });
            session
                .send
                .send(stream, Kind::Verdict, verdict.to_string().as_bytes())
                .unwrap();
            // Only then does the source fail: nothing of the image can be read there.
            while session.receive.next(stream).is_ok() {}
        },
    )
    .unwrap_err();
    assert!(failed.0.contains("the disk is full."), "{}", failed.0);
}

#[test]
fn a_sandbox_that_could_not_be_started_again_is_said_to_be_stopped_and_stays_written_down() {
    let world = a_stopped_sandbox("b6");
    world.docker.said(
        "container inspect --format {{.State.Running}} intentic-sandbox-b6",
        "true\n",
    );
    // Its docker goes away as it is being stopped.
    world.docker.in_turn(
        "version",
        &[Reply::Refused(
            "Cannot connect to the Docker daemon".to_string(),
        )],
    );
    let failed = move_to("b6", json!({ "ready": true }), |stream, session| {
        while session.receive.next(stream).is_ok() {}
    })
    .unwrap_err();
    assert!(
        failed
            .0
            .ends_with("It is stopped on this computer: start it with `ic sandbox start b6`."),
        "{}",
        failed.0
    );
    let left = attempt_of("m1").expect("the next run starts it");
    assert_eq!(leftover(&left, now_ms(), Some(false)), Leftover::Restart);
}

#[test]
fn a_docker_that_does_not_say_whether_the_sandbox_runs_moves_nothing() {
    let world = a_stopped_sandbox("b7");
    world.docker.refused(
        "container inspect --format {{.State.Running}} intentic-sandbox-b7",
        "Cannot connect to the Docker daemon",
    );
    let failed = move_to(
        "b7",
        serde_json::from_str(WARM).unwrap(),
        |stream, session| {
            assert!(
                session.receive.next(stream).is_err(),
                "a sandbox that may run is not copied as one that is stopped"
            );
        },
    )
    .unwrap_err();
    assert!(
        failed
            .0
            .starts_with("could not look for intentic-sandbox-b7"),
        "{}",
        failed.0
    );
    assert_eq!(load(), Journal::default());
}
