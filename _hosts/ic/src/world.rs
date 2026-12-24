//! A computer of a unit test's own: a scripted docker and an empty ic home, both this thread's alone. A thread the code
//! under test starts sees neither (its docker is refused, its home is a folder nobody reads): what runs over several
//! threads is tested as the whole program, in tests/.

use std::cell::RefCell;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

pub use crate::docker::fake::{Docker, Reply};

thread_local! {
    static HERE: RefCell<Option<(PathBuf, PathBuf)>> = const { RefCell::new(None) };
}

static REAL_DOCKER: AtomicBool = AtomicBool::new(false);

/// For the tests that are `#[ignore]`d because they need a real docker, and for nothing else.
pub fn use_the_real_docker() {
    REAL_DOCKER.store(true, Ordering::Relaxed);
}

pub struct World {
    pub docker: Docker,
    home: tempfile::TempDir,
}

impl World {
    #[allow(clippy::new_without_default)] // it changes what this thread sees
    pub fn new() -> World {
        let world = World {
            docker: Docker::new(),
            home: tempfile::tempdir().expect("a home for the test"),
        };
        let here = (world.docker.program(), world.home.path().to_path_buf());
        HERE.with(|held| *held.borrow_mut() = Some(here));
        world
    }

    /// ic's own home, `~/.intentic`.
    pub fn home(&self) -> &Path {
        self.home.path()
    }

    /// Has every container run with the pairs `given`, from an image whose own env is `own`.
    pub fn environment(&self, given: &[&str], own: &[&str]) {
        let framed = |pairs: &[&str]| {
            let framed: String = pairs.iter().map(|pair| format!("{pair}\0")).collect();
            format!("{framed}\n")
        };
        let whole = [own, given].concat();
        let docker = &self.docker;
        docker.said("inspect --format {{range .Config.Env}}", framed(&whole));
        docker.said("inspect --format {{.Image}}", "sha256:build\n");
        docker.said("image inspect --format {{range .Config.Env}}", framed(own));
    }
}

impl Drop for World {
    fn drop(&mut self) {
        HERE.with(|held| *held.borrow_mut() = None);
    }
}

/// The program every `docker` of a unit test is.
pub fn docker_program() -> PathBuf {
    if REAL_DOCKER.load(Ordering::Relaxed) {
        return PathBuf::from("docker");
    }
    HERE.with(|held| held.borrow().as_ref().map(|(docker, _)| docker.clone()))
        .unwrap_or_else(|| PathBuf::from("/nonexistent/a-test-with-no-world/docker"))
}

/// The world's ic home, when this thread has one.
pub fn home() -> Option<PathBuf> {
    HERE.with(|held| held.borrow().as_ref().map(|(_, home)| home.clone()))
}

#[allow(dead_code)]
/// A log in the world's home, for the calls that take one.
pub fn log() -> crate::logfile::Log {
    crate::logfile::Log::create("test").expect("a log")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_scripted_docker_answers_by_the_longest_words_in_turn_and_keeps_what_it_was_asked() {
        let world = World::new();
        let docker = &world.docker;
        docker.said("inspect", "short\n");
        docker.said("inspect --format {{.Id}}\n{{.Name}} box", "long");
        docker.in_turn(
            "ps",
            &[Reply::Said("one".into()), Reply::Refused("down".into())],
        );
        assert_eq!(
            crate::docker::inspect("other", "{{.Id}}").as_deref(),
            Some("short")
        );
        assert_eq!(
            crate::docker::inspect("box", "{{.Id}}\n{{.Name}}").as_deref(),
            Some("long")
        );
        assert_eq!(crate::docker::try_capture(&["ps"]).as_deref(), Some("one"));
        for _ in 0..2 {
            assert_eq!(
                crate::docker::capture(&["ps"]).unwrap_err().0,
                "docker ps failed: down"
            );
        }
        docker.said("exec -i box cat", "");
        assert!(crate::docker::exec_stdin_ok("box", &["cat"], b"a\0b"));
        assert_eq!(
            docker.given("exec -i box").as_deref(),
            Some(b"a\0b".as_slice())
        );
        docker.copies("cp box:/etc/hosts", "text");
        let to = world.home().join("copied");
        assert_eq!(crate::docker::cp_out("box", "/etc/hosts", &to), None);
        assert_eq!(std::fs::read_to_string(to).unwrap(), "text");
        assert!(
            crate::docker::cp_out("box", "/none", &world.home().join("x"))
                .unwrap()
                .starts_with("nothing is scripted for: docker cp box:/none")
        );
        assert_eq!(docker.ran_with("ps"), ["ps", "ps", "ps"]);
        assert_eq!(crate::logfile::intentic_home(), world.home());
    }

    #[test]
    fn a_test_with_no_world_has_no_docker() {
        assert!(!crate::docker::cli_present());
        assert!(crate::docker::capture(&["ps"]).is_err());
    }
}
