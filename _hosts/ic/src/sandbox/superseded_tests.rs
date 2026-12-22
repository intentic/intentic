use std::cell::{Cell, RefCell};

use serde_json::json;

use super::*;

/* A docker engine as this step sees one: its images, its containers and the files on their volumes. It answers the
questions the step asks and refuses anything else, `{{.ImageID}}` on `docker ps` among it, as the real CLI does. */

const NOW: u64 = 1_800_000_000_000;
const DAY: u64 = 24 * 60 * 60 * 1000;
const SEEN: &str = "unused-images.json";

/// A full id out of one letter pair, `aa` -> `sha256:aaaa…`.
fn id(pair: &str) -> String {
    format!("sha256:{}", pair.repeat(32))
}

#[derive(Default)]
struct Engine {
    images: RefCell<Vec<Value>>,
    /// Id, name, image id.
    containers: Vec<(String, String, String)>,
    /// `<container>:<path>` and its text.
    files: BTreeMap<String, String>,
    /// The first word(s) of a question it does not answer.
    silent: Option<&'static str>,
    removed: RefCell<Vec<String>>,
    /// The ids the registry serves, and how often it was asked.
    published: Vec<String>,
    offline: bool,
    asked: Cell<usize>,
}

impl Engine {
    fn image(&self, pair: &str, tags: &[&str], digests: &[&str], config: Value, layers: &[&str]) {
        self.images.borrow_mut().push(json!({
            "Id": id(pair),
            "RepoTags": tags,
            "RepoDigests": digests,
            "Config": config,
            "RootFS": { "Layers": layers },
        }));
    }

    /// A release whose tag moved on, as the classic store keeps one: under its digest.
    fn superseded(&self, pair: &str, layers: &[&str]) {
        self.image(
            pair,
            &[],
            &[&format!("{SANDBOX_REPOSITORY}@{}", id(pair))],
            json!({ "Labels": { IMAGE_SOURCE_LABEL: INTENTIC_SOURCE } }),
            layers,
        );
    }

    /// The same in the containerd store, which keeps no digest for it.
    fn dangling(&self, pair: &str, layers: &[&str]) {
        self.image(
            pair,
            &[],
            &[],
            json!({ "Labels": { IMAGE_SOURCE_LABEL: INTENTIC_SOURCE } }),
            layers,
        );
    }

    /// The release the tag names now.
    fn current(&self) {
        self.image(
            "cc",
            &["ghcr.io/intentic/sandbox:stable"],
            &[&format!("{SANDBOX_REPOSITORY}@{}", id("cc"))],
            json!({ "Labels": { IMAGE_SOURCE_LABEL: INTENTIC_SOURCE } }),
            &["os", "new"],
        );
    }

    fn container(&mut self, name: &str, image: &str) {
        self.containers
            .push((format!("id-of-{name}"), name.to_string(), id(image)));
    }

    fn file(&mut self, name: &str, path: &str, text: &str) {
        self.files
            .insert(format!("id-of-{name}:{path}"), text.to_string());
    }

    fn ask(&self, args: &[&str]) -> Answer<String> {
        let said = args.join(" ");
        if self.silent.is_some_and(|silent| said.starts_with(silent)) {
            return Err("docker did not answer in time".to_string());
        }
        match args {
            ["image", "ls", "--all", "--quiet", "--no-trunc"] => Ok(self
                .images
                .borrow()
                .iter()
                .map(|image| format!("{}\n", image["Id"].as_str().unwrap()))
                .collect()),
            ["image", "inspect", "--format", "{{json .}}", ids @ ..] => ids
                .iter()
                .map(|id| {
                    self.images
                        .borrow()
                        .iter()
                        .find(|image| {
                            image["Id"] == *id
                                || image["RepoTags"].as_array().unwrap().contains(&json!(id))
                        })
                        .map(|image| format!("{image}\n"))
                        .ok_or_else(|| format!("Error: No such image: {id}"))
                })
                .collect(),
            ["ps", "-aq", "--no-trunc"] => Ok(self
                .containers
                .iter()
                .map(|(id, ..)| format!("{id}\n"))
                .collect()),
            ["ps", "-a", "--no-trunc", "--format", "{{.ID}}\t{{.Names}}"] => Ok(self
                .containers
                .iter()
                .map(|(id, name, _)| format!("{id}\t{name}\n"))
                .collect()),
            ["container", "inspect", "--format", "{{.Image}}", ids @ ..] => ids
                .iter()
                .map(|id| {
                    self.containers
                        .iter()
                        .find(|(held, ..)| held == id)
                        .map(|(_, _, image)| format!("{image}\n"))
                        .ok_or_else(|| format!("Error: No such container: {id}"))
                })
                .collect(),
            ["cp", source, "-"] => self.files.get(*source).cloned().ok_or_else(|| {
                let (container, path) = source.split_once(':').unwrap();
                format!(
                    "Error response from daemon: Could not find the file {path} in container {container}"
                )
            }),
            ["rmi", name] => {
                self.images.borrow_mut().retain(|image| {
                    image["Id"] != *name
                        && !image["RepoTags"].as_array().unwrap().contains(&json!(name))
                });
                self.removed.borrow_mut().push(name.to_string());
                Ok(String::new())
            }
            _ => Err(format!("docker was asked something it cannot answer: {said}")),
        }
    }

    fn sweep_at(&self, home: &Path, now: u64, dry_run: bool) -> Answer<Vec<String>> {
        self.round_at(home, now, GRACE_MS, dry_run, &Image::superseded)
    }

    fn round_at(
        &self,
        home: &Path,
        now: u64,
        grace: u64,
        dry_run: bool,
        candidate: &dyn Fn(&Image) -> bool,
    ) -> Answer<Vec<String>> {
        Round {
            ask: &|args| self.ask(args),
            published: &|id| {
                self.asked.set(self.asked.get() + 1);
                if self.offline {
                    return Err("no route to host".to_string());
                }
                Ok(self.published.iter().any(|known| known == id))
            },
            home,
            seen: SEEN,
            now,
            grace,
            dry_run,
        }
        .run(candidate)
    }

    /// Two daily rounds: what the second leaves removed.
    fn two_rounds(&self, home: &Path) -> Vec<String> {
        assert_eq!(self.sweep_at(home, NOW, false), Ok(Vec::new()));
        self.sweep_at(home, NOW + DAY, false).expect("a round");
        self.removed.borrow().clone()
    }
}

fn home() -> tempfile::TempDir {
    tempfile::tempdir().expect("a home")
}

#[test]
fn a_release_the_tag_moved_off_goes_at_the_round_a_day_after_the_one_that_first_saw_it() {
    let engine = Engine::default();
    engine.current();
    engine.superseded("aa", &["os", "old"]);
    let home = home();
    assert_eq!(engine.sweep_at(home.path(), NOW, false), Ok(Vec::new()));
    assert_eq!(
        engine.sweep_at(home.path(), NOW + DAY / 2, false),
        Ok(Vec::new()),
        "the same day: an update under way may still want it"
    );
    assert_eq!(
        engine.sweep_at(home.path(), NOW + DAY, true),
        Ok(vec![format!("{SANDBOX_REPOSITORY}@sha256:aaaaaaaaaaaa")]),
        "a dry run names it"
    );
    assert!(engine.removed.borrow().is_empty(), "and removes nothing");
    assert_eq!(
        engine.sweep_at(home.path(), NOW + DAY, false),
        Ok(vec![format!("{SANDBOX_REPOSITORY}@sha256:aaaaaaaaaaaa")])
    );
    assert_eq!(*engine.removed.borrow(), vec![id("aa")]);
    assert_eq!(engine.asked.get(), 0, "docker already names it ours");
    assert!(!home.path().join(SEEN).exists(), "nothing is left to watch");
}

/// Months of releases, each prepared in the background and one a week applied: what stays is what is in use.
#[test]
fn releases_do_not_pile_up() {
    let mut engine = Engine::default();
    let home = home();
    let pairs: Vec<String> = (0x10..0x10 + 60).map(|n| format!("{n:02x}")).collect();
    let mut most = 0;
    for (day, pair) in pairs.iter().enumerate() {
        // The pull: the tag moves onto the new release and off the one before.
        for image in engine.images.borrow_mut().iter_mut() {
            image["RepoTags"] = json!([]);
        }
        engine.image(
            pair,
            &["ghcr.io/intentic/sandbox:stable"],
            &[&format!("{SANDBOX_REPOSITORY}@{}", id(pair))],
            json!({ "Labels": { IMAGE_SOURCE_LABEL: INTENTIC_SOURCE } }),
            &["os", pair],
        );
        if day % 7 == 0 {
            engine.containers.clear();
            engine.container("intentic-sandbox-lab", pair);
        }
        engine
            .sweep_at(home.path(), NOW + day as u64 * DAY, false)
            .expect("a round");
        most = most.max(engine.images.borrow().len());
    }
    // The current one, the running one, and the one seen unused today.
    assert!(most <= 4, "{most} images at once after 60 releases");
}

#[test]
fn an_image_a_container_runs_stays_whatever_the_containers_state_and_whoever_owns_it() {
    for name in [
        // Running or stopped: `docker ps -a` lists both alike.
        "intentic-sandbox-lab",
        "intentic-sandbox-lab.previous",
        "intentic-sandbox-lab.moved",
        "intentic-trash-lab",
        // Another sandbox on this computer, and a container of the person's own.
        "intentic-sandbox-other",
        "my-own-container",
    ] {
        let mut engine = Engine::default();
        engine.current();
        engine.superseded("aa", &["os", "old"]);
        engine.container(name, "aa");
        assert_eq!(
            engine.two_rounds(home().path()),
            Vec::<String>::new(),
            "{name}"
        );
    }
}

#[test]
fn a_rollback_pin_and_the_base_of_every_environment_build_that_stays_are_kept() {
    // A pin is a tag: the image has one, whatever the registry's tag does.
    let engine = Engine::default();
    engine.current();
    engine.image(
        "aa",
        &["intentic-sandbox-rollback-lab:aaaaaaaaaaaa"],
        &[&format!("{SANDBOX_REPOSITORY}@{}", id("aa"))],
        json!({ "Labels": { IMAGE_SOURCE_LABEL: INTENTIC_SOURCE } }),
        &["os", "old"],
    );
    assert!(engine.two_rounds(home().path()).is_empty());

    // An environment build names its base, and its base names its tools image.
    let engine = Engine::default();
    engine.current();
    engine.superseded("ee", &["os"]);
    engine.image(
        "aa",
        &[],
        &[&format!("{SANDBOX_REPOSITORY}@{}", id("aa"))],
        json!({ "Labels": {
            IMAGE_SOURCE_LABEL: INTENTIC_SOURCE,
            "dev.intentic.tools": format!("{SANDBOX_REPOSITORY}:tools-1.2.3@{}", id("ee")),
        } }),
        &["x", "old"],
    );
    engine.image(
        "bb",
        &["intentic-sandbox-env-lab:0123456789ab"],
        &[],
        json!({ "Labels": { identity::BASE_ID_LABEL: id("aa") } }),
        &["y", "recipe"],
    );
    assert!(engine.two_rounds(home().path()).is_empty());

    // One an older ic built carries no label: its layers say what it was built on.
    let engine = Engine::default();
    engine.current();
    engine.superseded("aa", &["os", "old"]);
    engine.image(
        "bb",
        &["intentic-sandbox-env-lab:0123456789ab"],
        &[],
        Value::Null,
        &["os", "old", "recipe"],
    );
    assert!(engine.two_rounds(home().path()).is_empty());
}

#[test]
fn an_image_only_a_record_names_stays() {
    // This home's record of a prepared update, of a live update, and of the swap before it.
    for (file, text) in [
        ("sandbox-lab.channel", format!("staged_base={}\n", id("aa"))),
        (
            "sandbox-lab.channel.before",
            format!("staged_base={}\n", id("aa")),
        ),
        (
            "sandbox-lab.applied",
            format!("container=c\nimage_id={}\n", id("aa")),
        ),
        // A pin whose tag is gone, by the twelve characters it was named with.
        (
            "sandbox-lab.channel",
            "previous=intentic-sandbox-rollback-lab:aaaaaaaaaaaa\n".to_string(),
        ),
    ] {
        let engine = Engine::default();
        engine.current();
        engine.superseded("aa", &["os", "old"]);
        let home = home();
        std::fs::write(home.path().join(file), &text).unwrap();
        assert!(engine.two_rounds(home.path()).is_empty(), "{file}: {text}");
    }
    // The copy on a sandbox's volume: another side of this computer keeps the sandbox, and its home is not readable here.
    for (name, path) in [
        ("intentic-sandbox-wsl", "/history/.ic/channel"),
        ("intentic-sandbox-wsl", "/history/.ic/channel.before"),
        ("intentic-sandbox-wsl", "/history/.ic/applied"),
        ("intentic-trash-wsl", "/history/.ic/applied"),
    ] {
        let mut engine = Engine::default();
        engine.current();
        engine.superseded("aa", &["os", "old"]);
        engine.container(name, "cc");
        engine.file(name, path, &format!("base_id={}\n", id("aa")));
        assert!(engine.two_rounds(home().path()).is_empty(), "{name}{path}");
    }
}

#[test]
fn a_persons_own_images_are_never_candidates() {
    let engine = Engine {
        published: vec![id("cc")],
        ..Engine::default()
    };
    engine.current();
    // Dangling builds of their own: one unrelated, one made FROM a release (it inherits the release's labels), and one
    // pulled by digest from somewhere else.
    engine.image("a1", &[], &[], json!({ "Labels": null }), &["z"]);
    engine.dangling("a2", &["os", "new", "mine"]);
    engine.image(
        "a3",
        &[],
        &[&format!("docker.io/library/postgres@{}", id("a3"))],
        json!({ "Labels": { IMAGE_SOURCE_LABEL: INTENTIC_SOURCE } }),
        &["p"],
    );
    // A release they tagged under a name of their own.
    engine.image(
        "a4",
        &["mine:keep"],
        &[&format!("{SANDBOX_REPOSITORY}@{}", id("a4"))],
        json!({ "Labels": { IMAGE_SOURCE_LABEL: INTENTIC_SOURCE } }),
        &["os", "old"],
    );
    let home = home();
    assert!(engine.two_rounds(home.path()).is_empty());
    assert_eq!(
        engine.asked.get(),
        1,
        "only the one with our source is asked about"
    );
    engine
        .sweep_at(home.path(), NOW + 2 * DAY, false)
        .expect("a round");
    assert_eq!(
        engine.asked.get(),
        1,
        "and never again once it is known to be built here"
    );
}

#[test]
fn a_release_docker_keeps_no_digest_for_goes_once_the_registry_serves_it() {
    let engine = Engine {
        published: vec![id("aa"), id("ab")],
        ..Engine::default()
    };
    engine.current();
    engine.dangling("aa", &["os", "old"]);
    engine.dangling("ab", &["os", "older"]);
    let mut gone = engine.two_rounds(home().path());
    gone.sort();
    assert_eq!(gone, vec![id("aa"), id("ab")]);

    // Offline it waits, and asks once a round, not once per image.
    let engine = Engine {
        offline: true,
        ..Engine::default()
    };
    engine.current();
    engine.dangling("aa", &["os", "old"]);
    engine.dangling("ab", &["os", "older"]);
    assert!(engine.two_rounds(home().path()).is_empty());
    assert_eq!(engine.asked.get(), 1);
}

#[test]
fn a_docker_that_leaves_one_question_open_loses_nothing() {
    for silent in [
        "image ls",
        "image inspect",
        "ps -aq",
        "ps -a ",
        "container inspect",
        "cp",
    ] {
        let mut engine = Engine::default();
        engine.current();
        engine.superseded("aa", &["os", "old"]);
        engine.container("intentic-sandbox-lab", "cc");
        let home = home();
        assert_eq!(engine.sweep_at(home.path(), NOW, false), Ok(Vec::new()));
        engine.silent = Some(silent);
        assert!(
            engine.sweep_at(home.path(), NOW + DAY, false).is_err(),
            "{silent}"
        );
        assert!(engine.removed.borrow().is_empty(), "{silent}");
    }
}

#[test]
fn an_image_used_again_starts_its_wait_over() {
    let mut engine = Engine::default();
    engine.current();
    engine.superseded("aa", &["os", "old"]);
    let home = home();
    assert_eq!(engine.sweep_at(home.path(), NOW, false), Ok(Vec::new()));
    engine.container("intentic-sandbox-lab", "aa");
    assert_eq!(
        engine.sweep_at(home.path(), NOW + DAY, false),
        Ok(Vec::new())
    );
    engine.containers.clear();
    assert_eq!(
        engine.sweep_at(home.path(), NOW + 2 * DAY, false),
        Ok(Vec::new())
    );
    assert_eq!(
        engine
            .sweep_at(home.path(), NOW + 3 * DAY, false)
            .map(|gone| gone.len()),
        Ok(1)
    );
}

#[test]
fn the_images_containers_run_are_read_by_inspecting_them() {
    let mut engine = Engine::default();
    assert_eq!(
        container_images(&|args| engine.ask(args)),
        Ok(HashSet::new()),
        "an engine with no container is asked nothing it cannot answer"
    );
    engine.container("a", "aa");
    engine.container("b", "aa");
    engine.container("c", "cc");
    assert_eq!(
        container_images(&|args| engine.ask(args)),
        Ok(HashSet::from([id("aa"), id("cc")]))
    );
    // A container that went between the two questions: both are asked again.
    let tries = Cell::new(0);
    let vanishing = |args: &[&str]| {
        if args[0] == "ps" && tries.replace(tries.get() + 1) == 0 {
            return Ok("id-of-gone\n".to_string());
        }
        engine.ask(args)
    };
    assert_eq!(
        container_images(&vanishing),
        Ok(HashSet::from([id("aa"), id("cc")]))
    );
}

#[test]
fn what_waits_another_round_holds_what_it_names_until_then() {
    let engine = Engine::default();
    engine.current();
    engine.superseded("ee", &["os-before"]);
    let home = home();
    assert_eq!(engine.sweep_at(home.path(), NOW, false), Ok(Vec::new()));
    // The release made on it lost its tag only today.
    engine.superseded("aa", &["os-before", "old"]);
    assert_eq!(
        engine.sweep_at(home.path(), NOW + DAY, false),
        Ok(Vec::new())
    );
    let gone = engine.sweep_at(home.path(), NOW + 2 * DAY, false);
    assert_eq!(gone.map(|gone| gone.len()), Ok(2));
}

/* An engine this device's sandboxes moved off. */

/// What a move to the other engine leaves there once its copies are gone: the release, two builds, a pin.
fn moved_off() -> Engine {
    let engine = Engine::default();
    engine.current();
    engine.superseded("aa", &["os", "old"]);
    for (pair, tag) in [
        ("b1", "intentic-sandbox-env-lab:0123456789ab"),
        ("b2", "intentic-sandbox-rollback-lab:b2b2b2b2b2b2"),
        ("b3", "intentic-sandbox-env-wsl:0123456789ab"),
        ("b4", "intentic-sandbox-rollback-wsl:env-b4b4b4b4b4b4"),
    ] {
        engine.image(pair, &[tag], &[], json!({}), &["os", "new", pair]);
    }
    // A build a rebuild left dangling, and one of the person's own made FROM a release.
    engine.image(
        "b5",
        &[],
        &[],
        json!({ "Labels": { IMAGE_SOURCE_LABEL: INTENTIC_SOURCE, identity::BASE_ID_LABEL: id("cc") } }),
        &["os", "new", "b5"],
    );
    engine.dangling("d3", &["else", "mine"]);
    engine.image("d1", &["alpine:3"], &[], json!({}), &["alpine"]);
    engine.image(
        "d2",
        &["mine/dev:latest"],
        &[],
        json!({ "Labels": { IMAGE_SOURCE_LABEL: INTENTIC_SOURCE } }),
        &["q", "mine"],
    );
    engine
}

fn cleared(engine: &Engine, names: &[&str]) -> Vec<String> {
    let names: Vec<String> = names.iter().map(|name| name.to_string()).collect();
    let mut gone = engine
        .round_at(home().path(), NOW, 0, false, &left_behind(&names))
        .expect("a round");
    gone.sort();
    gone
}

#[test]
fn an_engine_every_sandbox_left_is_cleared_of_ics_own_images_alone() {
    // A container of the person's own, which is what `docker ps --format {{.ImageID}}` used to stop at.
    let mut engine = moved_off();
    engine.container("my-postgres", "d1");
    assert_eq!(
        cleared(&engine, &["my-postgres"]),
        vec![
            "ghcr.io/intentic/sandbox:stable".to_string(),
            format!("{SANDBOX_REPOSITORY}@sha256:aaaaaaaaaaaa"),
            format!("{SANDBOX_REPOSITORY}@sha256:b5b5b5b5b5b5"),
            "intentic-sandbox-env-lab:0123456789ab".to_string(),
            "intentic-sandbox-env-wsl:0123456789ab".to_string(),
            "intentic-sandbox-rollback-lab:b2b2b2b2b2b2".to_string(),
            "intentic-sandbox-rollback-wsl:env-b4b4b4b4b4b4".to_string(),
        ]
    );
    let left: Vec<String> = engine
        .images
        .borrow()
        .iter()
        .map(|image| image["Id"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(left, vec![id("d3"), id("d1"), id("d2")]);
}

#[test]
fn a_sandbox_still_on_an_engine_others_left_keeps_its_builds_its_pins_and_the_release() {
    // One another side of this computer keeps, stopped.
    let mut engine = moved_off();
    engine.container("intentic-sandbox-wsl", "b3");
    assert_eq!(
        cleared(&engine, &["intentic-sandbox-wsl"]),
        vec![
            format!("{SANDBOX_REPOSITORY}@sha256:aaaaaaaaaaaa"),
            format!("{SANDBOX_REPOSITORY}@sha256:b5b5b5b5b5b5"),
            "intentic-sandbox-env-lab:0123456789ab".to_string(),
            "intentic-sandbox-rollback-lab:b2b2b2b2b2b2".to_string(),
        ]
    );
    // A moved copy still in its days, and a removed one still in the trash, keep what is theirs.
    for name in ["intentic-sandbox-wsl.moved", "intentic-trash-wsl"] {
        let mut engine = moved_off();
        engine.container(name, "b3");
        let gone = cleared(&engine, &[name]);
        assert!(gone.contains(&"intentic-sandbox-env-lab:0123456789ab".to_string()));
        assert!(
            !gone.iter().any(|image| image.contains("-wsl:")),
            "{name}: {gone:?}"
        );
        assert!(
            !gone.contains(&"ghcr.io/intentic/sandbox:stable".to_string()),
            "{name}: the build it runs is on it"
        );
    }
}
