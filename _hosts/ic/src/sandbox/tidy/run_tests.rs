//! Whole runs, against a docker and a home made for each: what goes, what stays, and what is said of either.

use super::*;
use crate::world::World;

const OURS: &str = "intentic-sandbox-work";
const NO_SUCH: &str = "Error response from daemon: No such container";
const THEIRS: &str = "windows";

/// `work` runs one build, names one pin, and has an older build and a pin nothing names; `gone` has nothing but an
/// image; one image is a person's own.
const IMAGES: &str = "\
intentic-sandbox-env-work:aaaaaaaaaaaa aaaaaaaaaaaa
intentic-sandbox-env-work:bbbbbbbbbbbb bbbbbbbbbbbb
intentic-sandbox-rollback-work:111111111111 111111111111
intentic-sandbox-rollback-work:222222222222 222222222222
intentic-sandbox-env-gone:cccccccccccc cccccccccccc
intentic-sandbox-env-work:mine dddddddddddd
postgres:18 eeeeeeeeeeee
";
const GONE_IMAGE: &str = "intentic-sandbox-env-gone:cccccccccccc";

/// A computer with a docker that answers, where `live` are the sandboxes and `markers` the trash.
fn device(live: &str, markers: &str, images: &str, volumes: &str) -> World {
    let world = World::new();
    let docker = &world.docker;
    docker.said("version", "linux\n");
    docker.said("info", "linux\n");
    docker.said("ps", live);
    docker.said("volume ls -q --filter name=intentic-trashed-", markers);
    docker.said("images --format", images);
    docker.said("images -q --no-trunc --filter dangling=true", "");
    docker.said("volume ls --format", volumes);
    docker.said("network ls", "");
    docker.refused("container inspect", NO_SUCH);
    docker.refused("inspect", NO_SUCH);
    docker.refused("cp", "Error response from daemon: Could not find the file");
    for quiet in ["builder prune", "buildx du", "rmi", "volume create"] {
        docker.said(quiet, "");
    }
    world
}

/// A container that stands, what it runs, and the side that made it.
fn stands(world: &World, container: &str, image: &str, side: &str) {
    let docker = &world.docker;
    let read = |what: &str| format!("container inspect --format {what} {container}");
    docker.said(&read("{{.Name}}"), format!("/{container}\n"));
    docker.said(&read("{{.Image}}"), format!("sha256:{image}\n"));
    docker.said(&read("{{.Id}}"), format!("id-{container}\n"));
    let made = Side::parse(side).unwrap();
    let env = made.env.as_deref().unwrap_or(&made.platform);
    docker.said(
        &format!("inspect --format {{{{range .Config.Env}}}}{{{{.}}}}{{{{printf \"\\x00\"}}}}{{{{end}}}} {container}"),
        format!("HOST_PLATFORM={}\0HOST_ENV={env}\0\n", made.platform),
    );
}

fn mine() -> String {
    side::here().wire()
}

/// The image each of `work`'s tags names, its container, and its record.
fn work_stands(world: &World) {
    stands(world, OURS, "aaaaaaaaaaaa", &mine());
    for (tag, id) in [
        ("env-work:aaaaaaaaaaaa", "aaaaaaaaaaaa"),
        ("env-work:bbbbbbbbbbbb", "bbbbbbbbbbbb"),
        ("rollback-work:111111111111", "111111111111"),
        ("rollback-work:222222222222", "222222222222"),
    ] {
        names(world, &format!("intentic-sandbox-{tag}"), id);
    }
    let record = ChannelRecord {
        current: Some("ghcr.io/intentic/sandbox:stable".to_string()),
        previous: Some("intentic-sandbox-rollback-work:111111111111".to_string()),
        side: Some(mine()),
        ..ChannelRecord::default()
    };
    record::write_file(&record::record_path("work"), &record).unwrap();
}

/// Docker's answer to which image a tag names now.
fn names(world: &World, reference: &str, id: &str) {
    world.docker.said(
        &format!("image inspect --format {{{{.Id}}}} {reference}"),
        format!("sha256:{id}\n"),
    );
}

/// What docker was asked to change.
fn changes(world: &World) -> Vec<String> {
    let changing = |ran: &String| {
        [
            "rmi ",
            "volume create ",
            "volume rm ",
            "network rm ",
            "rm ",
            "stop ",
            "image prune ",
            "rename ",
        ]
        .iter()
        .any(|verb| ran.starts_with(verb))
    };
    world.docker.ran().into_iter().filter(changing).collect()
}

fn ran(dry_run: bool) -> Value {
    let (tally, purged) = tidied(dry_run, true).unwrap();
    report(&tally, dry_run, &purged)
}

fn write(name: &str, text: &str) {
    let path = intentic_home().join(name);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

fn age(name: &str, days: u64) {
    let at = std::time::SystemTime::now() - Duration::from_secs(days * 24 * 3600);
    let path = intentic_home().join(name);
    std::fs::File::open(path).unwrap().set_modified(at).unwrap();
}

fn there(name: &str) -> bool {
    intentic_home().join(name).exists()
}

#[test]
fn what_no_sandbox_can_use_goes_and_what_one_can_use_stays() {
    for dry_run in [true, false] {
        let world = device(&format!("{OURS}\n"), "", IMAGES, "");
        work_stands(&world);
        let going = [
            GONE_IMAGE,
            "intentic-sandbox-env-work:bbbbbbbbbbbb",
            "intentic-sandbox-rollback-work:222222222222",
        ];
        // A dry run names the very images a real one removes, and removes none.
        assert_eq!(ran(dry_run)["images"], json!(going));
        let removed: Vec<String> = going.iter().map(|image| format!("rmi {image}")).collect();
        assert_eq!(changes(&world), if dry_run { Vec::new() } else { removed });
    }
}

#[test]
fn what_brings_a_removed_sandbox_back_stays() {
    let marker = format!("intentic-trashed-{}-work\n", trash::now_secs());
    let world = device("", &marker, IMAGES, "");
    work_stands(&world);
    world.docker.refused(
        &format!("container inspect --format {{{{.Image}}}} {OURS}"),
        NO_SUCH,
    );
    stands(&world, "intentic-trash-work", "bbbbbbbbbbbb", &mine());
    ran(false);
    assert_eq!(
        changes(&world),
        [
            GONE_IMAGE,
            "intentic-sandbox-env-work:aaaaaaaaaaaa",
            "intentic-sandbox-rollback-work:222222222222",
        ]
        .map(|image| format!("rmi {image}"))
    );
}

#[test]
fn a_pin_that_only_the_record_on_the_volume_names_stays() {
    let world = device(&format!("{OURS}\n"), "", IMAGES, "");
    work_stands(&world);
    let theirs = ChannelRecord {
        previous: Some("intentic-sandbox-rollback-work:222222222222".to_string()),
        ..ChannelRecord::default()
    };
    world.docker.copies(
        &format!("cp {OURS}:/history/.ic/channel"),
        record::serialize(&theirs),
    );
    ran(false);
    assert_eq!(
        changes(&world),
        [GONE_IMAGE, "intentic-sandbox-env-work:bbbbbbbbbbbb"].map(|image| format!("rmi {image}"))
    );
}

#[test]
fn a_pin_whose_record_or_container_cannot_be_read_is_kept_and_the_sandbox_is_named() {
    let silent = "error during connect: the engine is busy";
    for which in ["record", "container", "volume"] {
        let world = device(&format!("{OURS}\n"), "", IMAGES, "");
        work_stands(&world);
        let record = record::record_path("work");
        match which {
            "container" => world.docker.refused(
                &format!("container inspect --format {{{{.Image}}}} {OURS}"),
                silent,
            ),
            "volume" => world
                .docker
                .refused(&format!("cp {OURS}:/history/.ic/channel"), silent),
            _ => {
                std::fs::remove_file(&record).unwrap();
                std::fs::create_dir(&record).unwrap();
            }
        }
        let said = ran(false);
        // The gone sandbox's image went, and nothing of this one.
        assert_eq!(changes(&world), [format!("rmi {GONE_IMAGE}")], "{which}");
        assert_eq!(said["skippedUnknown"][0]["slug"], "work", "{which}");
        assert_eq!(record.is_dir(), which == "record");
    }
}

#[test]
fn an_image_docker_will_not_say_the_id_of_is_kept() {
    let world = device(&format!("{OURS}\n"), "", IMAGES, "");
    work_stands(&world);
    world.docker.refused(
        "image inspect --format {{.Id}} intentic-sandbox-env-work:bbbbbbbbbbbb",
        "the engine is busy",
    );
    assert_eq!(
        ran(false)["images"],
        json!([GONE_IMAGE, "intentic-sandbox-rollback-work:222222222222"])
    );
}

#[test]
fn another_sides_sandbox_is_left_alone_running_or_in_the_trash() {
    let images = "intentic-sandbox-rollback-theirs:111111111111 111111111111\n";
    let volumes = "intentic-workspace-theirs\t\n";
    for trashed in [false, true] {
        let world = if trashed {
            let marker = format!("intentic-trashed-{}-theirs\n", trash::now_secs());
            let world = device("", &marker, images, volumes);
            stands(&world, "intentic-trash-theirs", "aaaaaaaaaaaa", THEIRS);
            world
        } else {
            let world = device("intentic-sandbox-theirs\n", "", images, volumes);
            stands(&world, "intentic-sandbox-theirs", "aaaaaaaaaaaa", THEIRS);
            // Its keeper said so a minute ago.
            let beat = side::beat_body(&Side::parse(THEIRS).unwrap(), None);
            world.docker.copies(
                &format!("cp intentic-sandbox-theirs:{}", side::KEEPER_FILE),
                beat.to_string(),
            );
            world
        };
        names(
            &world,
            "intentic-sandbox-rollback-theirs:111111111111",
            "111111111111",
        );
        let said = ran(false);
        assert_eq!(changes(&world), Vec::<String>::new());
        assert_eq!(said["images"], json!([]));
        assert_eq!(said["orphanVolumes"], json!([]));
    }
}

#[test]
fn a_dry_run_names_the_sandboxes_whose_recovery_window_is_over_and_what_goes_with_them() {
    let images = "\
intentic-sandbox-env-old:aaaaaaaaaaaa aaaaaaaaaaaa
intentic-sandbox-env-young:bbbbbbbbbbbb bbbbbbbbbbbb
";
    let markers = format!(
        "intentic-trashed-1000-old\nintentic-trashed-{}-young\n",
        trash::now_secs()
    );
    let world = device("", &markers, images, "");
    stands(&world, "intentic-trash-old", "aaaaaaaaaaaa", &mine());
    stands(&world, "intentic-trash-young", "bbbbbbbbbbbb", &mine());
    names(
        &world,
        "intentic-sandbox-env-old:aaaaaaaaaaaa",
        "aaaaaaaaaaaa",
    );
    names(
        &world,
        "intentic-sandbox-env-young:bbbbbbbbbbbb",
        "bbbbbbbbbbbb",
    );
    let said = ran(true);
    assert_eq!(said["purgedFromTrash"], json!(["old"]));
    assert_eq!(
        said["images"],
        json!(["intentic-sandbox-env-old:aaaaaaaaaaaa"])
    );
    assert_eq!(changes(&world), Vec::<String>::new());
}

#[test]
fn a_sandbox_set_up_or_restored_while_tidy_runs_is_not_gone_any_more() {
    use crate::world::Reply;
    for back in ["intentic-sandbox-gone", "intentic-sandbox-gone.previous"] {
        let world = device(
            "",
            "",
            &format!("{GONE_IMAGE} cccccccccccc\n"),
            &format!("intentic-workspace-gone\t{}\n", mine()),
        );
        stands(&world, OURS, "aaaaaaaaaaaa", &mine());
        write(
            "sandbox-gone.channel",
            &format!("current=img\nside={}\n", mine()),
        );
        world.docker.in_turn(
            "ps",
            &[
                Reply::Said(format!("{OURS}\n")),
                Reply::Said(format!("{OURS}\n{back}\n")),
            ],
        );
        let said = ran(false);
        assert_eq!(changes(&world), Vec::<String>::new());
        assert!(there("sandbox-gone.channel"));
        assert_eq!(said["records"], json!([]));
    }
}

#[test]
fn a_listing_docker_would_not_give_stops_the_run_before_anything_is_removed() {
    for words in [
        "ps",
        "volume ls -q --filter name=intentic-trashed-",
        "images --format",
        "volume ls --format",
        "network ls",
    ] {
        let world = device(&format!("{OURS}\n"), "", IMAGES, "");
        world
            .docker
            .refused(words, "Error response from daemon: snapshotter failed");
        let why = tidied(false, true).err().expect("it stopped").0;
        assert!(why.starts_with("Nothing was removed."), "{words}: {why}");
        assert_eq!(changes(&world), Vec::<String>::new());
    }
}

#[test]
fn records_of_sandboxes_that_are_gone_are_archived_under_todays_date() {
    for dry_run in [true, false] {
        let world = device(&format!("{OURS}\n"), "", "", "");
        stands(&world, OURS, "aaaaaaaaaaaa", &mine());
        for name in [
            "sandbox-gone.channel",
            "sandbox-gone.channel.before",
            "sandbox-work.channel",
        ] {
            write(name, &format!("current=img\nside={}\n", mine()));
            age(name, 200);
        }
        let said = ran(dry_run);
        assert_eq!(said["records"], json!(["gone"]));
        assert!(there("sandbox-work.channel"));
        assert_eq!(there("sandbox-gone.channel"), dry_run);
        if !dry_run {
            for name in ["sandbox-gone.channel", "sandbox-gone.channel.before"] {
                let at = modified_ms(&archive_dir().join(name)).unwrap();
                assert!(now_ms().saturating_sub(at) < 60_000, "{name}");
            }
            // The archive's days are counted from there, so the same run took none of them.
            assert_eq!(said["recordsPruned"], 0);
        }
    }
}

#[test]
fn a_record_that_does_not_read_is_left_and_one_that_names_no_side_is_given_one() {
    let live = format!("{OURS}\nintentic-sandbox-odd\nintentic-sandbox-theirs\n");
    let world = device(&live, "", "", "");
    stands(&world, OURS, "aaaaaaaaaaaa", &mine());
    stands(&world, "intentic-sandbox-odd", "aaaaaaaaaaaa", &mine());
    stands(&world, "intentic-sandbox-theirs", "aaaaaaaaaaaa", THEIRS);
    write("sandbox-work.channel", "current=img\n");
    std::fs::create_dir(record::record_path("odd")).unwrap();
    write("sandbox-theirs.channel", "report_key=k\n");
    let said = ran(false);
    let work = record::read("work").unwrap();
    assert_eq!(work.side, Some(mine()));
    assert_eq!(work.current.as_deref(), Some("img"));
    assert!(record::record_path("odd").is_dir());
    assert_eq!(said["skippedUnknown"][0]["slug"], "odd");
    // Another side's sandbox, of which this home held only a report key.
    assert_eq!(said["records"], json!(["theirs"]));
    assert!(there("records-archive/sandbox-theirs.channel"));
}

#[test]
fn volumes_nothing_claims_go_into_the_trash_only_unattended_and_only_this_sides() {
    let volumes = format!(
        "intentic-workspace-mine\t{}\nintentic-history-mine\t\nintentic-workspace-theirs\t{THEIRS}\nintentic-workspace-noted\t\npostgres-data\t\nintentic-workspace-runner-ci\t\n",
        mine()
    );
    for (unattended, dry_run) in [(true, true), (true, false), (false, false)] {
        let world = device("", "", "", &volumes);
        // Known here by its record, which goes first; its volumes follow in the same run.
        write("sandbox-noted.channel", "current=img\n");
        let (tally, purged) = tidied(dry_run, unattended).unwrap();
        let said = report(&tally, dry_run, &purged);
        // A dry run says the same sets as a real one, and a person's run only names them.
        assert_eq!(
            said["trashedVolumeSets"],
            if unattended {
                json!(["mine", "noted"])
            } else {
                json!([])
            }
        );
        let made = changes(&world);
        if unattended && !dry_run {
            assert_eq!(made.len(), 2);
            assert!(made[0].ends_with("-mine") && made[1].ends_with("-noted"));
        } else {
            assert_eq!(made, Vec::<String>::new());
        }
        assert_eq!(said["otherSidesVolumes"][0]["slug"], "theirs");
        let named = said["orphanVolumes"].to_string();
        assert!(!named.contains("postgres-data") && !named.contains("runner-ci"));
    }
}

#[test]
fn a_sandbox_another_ic_run_holds_is_left_for_the_next_tidy() {
    let world = device(
        "intentic-sandbox-held-a\n",
        "",
        "intentic-sandbox-env-held-a:bbbbbbbbbbbb bbbbbbbbbbbb\nintentic-sandbox-env-held-b:cccccccccccc cccccccccccc\n",
        "intentic-workspace-held-b\t\n",
    );
    stands(&world, "intentic-sandbox-held-a", "aaaaaaaaaaaa", &mine());
    write("sandbox-held-b.channel", "current=img\n");
    let held: Vec<std::fs::File> = ["held-a", "held-b"]
        .iter()
        .map(|slug| {
            let name = format!("locks/sandbox-{slug}.lock");
            write(&name, "");
            let file = std::fs::File::options()
                .write(true)
                .open(intentic_home().join(name))
                .unwrap();
            file.try_lock().unwrap();
            file
        })
        .collect();
    let said = ran(false);
    drop(held);
    assert_eq!(changes(&world), Vec::<String>::new());
    assert!(there("sandbox-held-b.channel"));
    assert_eq!(said["skippedBusy"], json!(["held-a", "held-b"]));
}

#[test]
fn the_backups_of_a_sandbox_long_gone_go_with_its_key_and_fresher_ones_stay() {
    for dry_run in [true, false] {
        let world = device(&format!("{OURS}\n"), "", "", "");
        stands(&world, OURS, "aaaaaaaaaaaa", &mine());
        for (slug, days) in [("long", 31), ("fresh", 29), ("work", 100)] {
            write(&format!("backups/{slug}/repo/config"), "c");
            write(&format!("keys/backup-{slug}.key"), "k");
            age(&format!("backups/{slug}/repo"), days);
        }
        let said = ran(dry_run);
        assert_eq!(said["backups"].as_array().unwrap().len(), 1);
        assert_eq!(said["backups"][0]["slug"], "long");
        for slug in ["fresh", "work"] {
            assert!(there(&format!("backups/{slug}/repo/config")));
        }
        assert_eq!(there("backups/long"), dry_run);
        assert_eq!(there("keys/backup-long.key"), dry_run);
    }
}
