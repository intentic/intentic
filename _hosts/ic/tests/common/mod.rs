//! A computer for a test of the whole program: an empty home and a scripted docker ahead of any other on PATH.
//!
//! No test here may reach this computer's own docker. The scripted one is the first on PATH and answers `--version`
//! (checked before anything is run), and `DOCKER_HOST` names an address nobody listens on, for a `docker` found some
//! other way.
#![allow(dead_code)] // each file of tests uses its part

#[path = "../../src/docker/fake.rs"]
mod fake;

pub use fake::{Docker, Reply};
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};

pub struct Machine {
    pub docker: Docker,
    home: tempfile::TempDir,
}

/// How a run ended.
#[derive(Debug)]
pub struct Ran {
    pub code: i32,
    pub stdout: String,
    pub stderr: String,
}

impl Ran {
    /// Both streams, for an assertion that does not care which.
    pub fn said(&self) -> String {
        format!("{}{}", self.stdout, self.stderr)
    }
}

impl From<Output> for Ran {
    fn from(out: Output) -> Ran {
        Ran {
            code: out.status.code().unwrap_or(-1),
            stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
        }
    }
}

impl Machine {
    #[allow(clippy::new_without_default)] // it makes files
    pub fn new() -> Machine {
        let docker = Docker::new();
        docker.said("version --format {{.Server.Os}}", "linux");
        docker.said(
            "version --format {{.Server.Platform.Name}}|{{.Server.Version}}",
            "Docker Engine - Community|29.0.0",
        );
        let machine = Machine {
            docker,
            home: tempfile::tempdir().expect("a home"),
        };
        std::fs::create_dir_all(machine.ic_home()).unwrap();
        machine
    }

    pub fn home(&self) -> &Path {
        self.home.path()
    }

    /// `~/.intentic`.
    pub fn ic_home(&self) -> PathBuf {
        self.home().join(".intentic")
    }

    /// Writes a file under `~/.intentic`.
    pub fn write(&self, path: &str, text: &str) {
        let path = self.ic_home().join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    /// A file under `~/.intentic`, when it is there.
    pub fn read(&self, path: &str) -> Option<String> {
        std::fs::read_to_string(self.ic_home().join(path)).ok()
    }

    pub fn has(&self, path: &str) -> bool {
        self.ic_home().join(path).symlink_metadata().is_ok()
    }

    pub fn command(&self, args: &[&str]) -> Command {
        let path = format!("{}:/usr/bin:/bin", self.docker.bin().display());
        let mut asked = Command::new("docker");
        asked.arg("--version").env_clear().env("PATH", &path);
        let answer = Ran::from(asked.output().expect("the scripted docker runs"));
        assert!(answer.stdout.contains("scripted"), "{answer:?}");
        let mut ic = Command::new(env!("CARGO_BIN_EXE_ic"));
        ic.args(args)
            .env_clear()
            .env("PATH", path)
            .env("HOME", self.home())
            .env("DOCKER_HOST", "tcp://127.0.0.1:1")
            .env("LANG", "C.UTF-8")
            .stdin(Stdio::null());
        ic
    }

    /// Runs `ic <args>` to its end.
    pub fn ic(&self, args: &[&str]) -> Ran {
        self.docker.forget();
        Ran::from(self.command(args).output().expect("ic runs"))
    }
}
