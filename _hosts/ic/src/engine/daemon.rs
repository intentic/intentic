//! Which daemon the engine runs: Docker's own `dockerd`, or `engined`, our fork of Kiri (engine/daemon), which speaks
//! the same API (`ic engine daemon`). Each keeps its images, volumes and containers in a folder of its own on the
//! engine's disk and sees nothing of the other's, so changing it is a planned stop and a start, and changing it back
//! finds everything as it was left. The keeper (engine/rootfs/intentic-engine) reads the choice from the distro.

use super::moves::DOCKER_DATA;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Daemon {
    Dockerd,
    Engined,
}

impl Daemon {
    pub fn id(self) -> &'static str {
        match self {
            Daemon::Dockerd => "dockerd",
            Daemon::Engined => "engined",
        }
    }

    pub fn parse(id: &str) -> Option<Daemon> {
        [Daemon::Dockerd, Daemon::Engined]
            .into_iter()
            .find(|daemon| daemon.id() == id)
    }

    pub fn other(self) -> Daemon {
        match self {
            Daemon::Dockerd => Daemon::Engined,
            Daemon::Engined => Daemon::Dockerd,
        }
    }

    /// Where it keeps everything, in the engine's distro.
    pub fn data(self) -> &'static str {
        match self {
            Daemon::Dockerd => DOCKER_DATA,
            Daemon::Engined => "/var/lib/intentic-engine/engined",
        }
    }
}

/// What the distro says: the daemon chosen, and the build of `engined` in it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Chosen {
    pub daemon: Daemon,
    pub engined: Option<String>,
}

/// The choice, where the keeper reads it.
pub(super) const CHOICE_PATH: &str = "/etc/intentic-engine/daemon";

/// Prints what [`chosen`] reads, a line each and an empty one for what is not there. `echo` ends each line, whether or not
/// the file does.
pub(super) const READ: &str = r#"echo "$(cat /etc/intentic-engine/daemon 2>/dev/null)"
[ -x /usr/local/bin/engined ] && [ -x /usr/local/bin/engined-init ] && echo "$(cat /usr/local/share/engined/version 2>/dev/null)" || echo"#;

/// Puts the build it is handed on stdin (engine/daemon/build.sh's tarball) into the distro. Beside the old one and moved
/// over it, since a running engine still runs that; its licence and notices go with it.
pub(super) const INSTALL: &str = r#"set -eu
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
tar -xzf - -C "$work" ./engined ./engined-init ./version ./LICENSE ./NOTICE ./CHANGES
"$work/engined" --version >/dev/null
mkdir -p /usr/local/share/engined
for bin in engined-init engined; do
  install -m 755 "$work/$bin" "/usr/local/bin/$bin.new"
  mv -f "/usr/local/bin/$bin.new" "/usr/local/bin/$bin"
done
cp "$work/LICENSE" "$work/NOTICE" "$work/CHANGES" "$work/version" /usr/local/share/engined/"#;

/// Pure: [`READ`]'s answer.
pub(super) fn chosen(said: &str) -> Chosen {
    let mut lines = said.lines().map(str::trim);
    Chosen {
        daemon: lines
            .next()
            .and_then(Daemon::parse)
            .unwrap_or(Daemon::Dockerd),
        engined: lines
            .next()
            .filter(|version| !version.is_empty())
            .map(str::to_string),
    }
}

/// What `ic engine daemon <next>` does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Plan {
    Nothing,
    /// The daemon already chosen gets another build, its sandboxes left running where it can be handed over.
    Renew,
    /// The engine stops in order and starts on the other daemon.
    Switch,
    /// `engined` is asked for, and there is no build of it: neither in the distro nor given.
    NoBuild,
}

/// Pure.
pub fn plan(now: &Chosen, next: Daemon, build_given: bool) -> Plan {
    if next == Daemon::Engined && now.engined.is_none() && !build_given {
        return Plan::NoBuild;
    }
    match (now.daemon == next, build_given) {
        (true, true) => Plan::Renew,
        (true, false) => Plan::Nothing,
        (false, _) => Plan::Switch,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEEPER: &str = include_str!("../../engine/rootfs/intentic-engine");
    const BUILD: &str = include_str!("../../engine/daemon/build.sh");

    #[test]
    fn a_distro_nobody_chose_in_runs_dockerd() {
        let fresh = chosen("\n\n");
        assert_eq!(fresh.daemon, Daemon::Dockerd);
        assert_eq!(fresh.engined, None);
        assert_eq!(chosen("").daemon, Daemon::Dockerd);
        let other = chosen("engined\n0.3.4-intentic.1\n");
        assert_eq!(other.daemon, Daemon::Engined);
        assert_eq!(other.engined.as_deref(), Some("0.3.4-intentic.1"));
    }

    /// The choice is written as its bare name, without an end of line, and the build's version must not run on from it.
    #[cfg(unix)]
    #[test]
    fn the_choice_is_read_as_it_is_written() {
        let distro = std::env::temp_dir().join(format!("ic-daemon-choice-{}", std::process::id()));
        std::fs::create_dir_all(&distro).unwrap();
        let read = || {
            let script = READ
                .replace("/etc/intentic-engine", &distro.to_string_lossy())
                .replace("/usr/local/bin", &distro.to_string_lossy())
                .replace("/usr/local/share/engined", &distro.to_string_lossy());
            let ran = std::process::Command::new("sh")
                .args(["-c", &script])
                .output()
                .unwrap();
            assert!(ran.status.success(), "{ran:?}");
            chosen(&String::from_utf8_lossy(&ran.stdout))
        };
        assert_eq!(read(), chosen(""));
        std::fs::write(distro.join("daemon"), Daemon::Engined.id()).unwrap();
        assert_eq!(read(), chosen("engined\n\n"));
        for bin in ["engined", "engined-init"] {
            use std::os::unix::fs::OpenOptionsExt;
            std::fs::OpenOptions::new()
                .create(true)
                .truncate(true)
                .write(true)
                .mode(0o755)
                .open(distro.join(bin))
                .unwrap();
        }
        std::fs::write(distro.join("version"), "0.3.4-intentic.1").unwrap();
        assert_eq!(read(), chosen("engined\n0.3.4-intentic.1\n"));
        std::fs::remove_dir_all(&distro).unwrap();
    }

    #[test]
    fn engined_needs_a_build_and_a_new_build_of_it_is_no_switch() {
        let bare = chosen("\n\n");
        assert_eq!(plan(&bare, Daemon::Engined, false), Plan::NoBuild);
        assert_eq!(plan(&bare, Daemon::Engined, true), Plan::Switch);
        assert_eq!(plan(&bare, Daemon::Dockerd, false), Plan::Nothing);
        let on_it = chosen("engined\n1\n");
        assert_eq!(plan(&on_it, Daemon::Engined, true), Plan::Renew);
        assert_eq!(plan(&on_it, Daemon::Engined, false), Plan::Nothing);
        assert_eq!(plan(&on_it, Daemon::Dockerd, false), Plan::Switch);
        // Chosen, and its binaries gone: the keeper does not start, and choosing it again says what is missing.
        assert_eq!(
            plan(&chosen("engined\n\n"), Daemon::Engined, false),
            Plan::NoBuild
        );
    }

    #[test]
    fn the_keeper_and_the_build_use_the_same_names() {
        for part in [
            format!("cat {CHOICE_PATH}"),
            "/usr/local/bin/engined-init".to_string(),
            format!("DAEMON_DATA=\"{}\"", Daemon::Dockerd.data()),
            format!("DAEMON_DATA=\"{} ", Daemon::Engined.data()),
        ] {
            assert!(KEEPER.contains(&part), "{part}");
        }
        for file in [
            "engined engined-init",
            "LICENSE",
            "NOTICE",
            "CHANGES",
            "version",
        ] {
            assert!(BUILD.contains(file), "{file}");
        }
    }
}
