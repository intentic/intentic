//! What ic asks of the engine's keeper (engine/rootfs/intentic-engine) so that no sandbox is cut off for something
//! planned: ending in order, and handing a running engine over to a newer one. The commands run inside the distro; both
//! work against a keeper of an older ic, which writes no `keeper.pid`.

use super::daemon::Daemon;

/// Ends the engine and waits for its keeper, whose lock is free once every container is stopped and its helpers are gone
/// (engine/rootfs/teardown waits the same way). dockerd starts what was stopped this way again at its next start. The
/// keeper does it, since containers now outlive a dockerd that is only told to end; an older keeper has no such dockerd.
/// Its pid is looked at first: busybox's `kill ""` answers success, so nothing would fall back to dockerd.
pub(super) const END_IN_ORDER: &str = r#"keeper="$(cat /run/intentic-engine/keeper.pid 2>/dev/null)"
{ [ -n "$keeper" ] && kill -TERM "$keeper" 2>/dev/null; } || pkill -TERM dockerd
timeout 80 flock /run/intentic-engine/keeper.lock true"#;

/// Hands the running engine over to the keeper and binaries ic has just written, its containers left running, and ends
/// once the next dockerd is there. Ends with 1 when there is none within a minute.
pub(super) const HAND_OVER: &str = r#"old="$(cat /var/run/docker.pid)"
keeper="$(cat /run/intentic-engine/keeper.pid)"
[ -n "$old" ] && [ -n "$keeper" ] && kill -USR1 "$keeper" || exit 1
tries=0
while [ "$tries" -lt 300 ]; do
  now="$(cat /var/run/docker.pid 2>/dev/null)"
  [ -n "$now" ] && [ "$now" != "$old" ] && exit 0
  sleep 0.2
  tries=$((tries + 1))
done
exit 1"#;

/// `docker info --format` for [`can_hand_over`].
pub(super) const RUNNING_FORMAT: &str = "{{.LiveRestoreEnabled}} {{.ServerVersion}}";

/// Whether the running daemon, read with [`RUNNING_FORMAT`], can give way to its next with its containers running: it
/// was started to leave them running, and both are of one release. Docker supports taking containers over between patch
/// releases of one version only. engined says of itself whether its next can: a build that cannot take containers over
/// ends them and starts them again. Pure.
pub(super) fn can_hand_over(said: &str, daemon: Daemon, next_docker: &str) -> bool {
    let Some(("true", running)) = said.trim().split_once(' ') else {
        return false;
    };
    daemon == Daemon::Engined
        || (release(running).is_some() && release(running) == release(next_docker))
}

/// `29.9` of `29.9.0`.
fn release(version: &str) -> Option<(u32, u32)> {
    let mut parts = version.split('.');
    Some((parts.next()?.parse().ok()?, parts.next()?.parse().ok()?))
}

/// What the keeper wrote in its state folder.
#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct KeeperNotes {
    /// The network its daemon is in: `isolated` or `shared`.
    pub network: Option<String>,
    pub disk_read_only: bool,
    /// None from a keeper that knew dockerd alone.
    pub daemon: Option<Daemon>,
}

/// The notes as `cat network read-only daemon` prints them. Pure.
pub(super) fn keeper_notes(said: &str) -> KeeperNotes {
    let mut notes = KeeperNotes::default();
    for line in said.lines().map(str::trim) {
        match line {
            "isolated" | "shared" => notes.network = Some(line.to_string()),
            // The mount that went read-only: a path.
            _ if line.starts_with('/') => notes.disk_read_only = true,
            _ => notes.daemon = Daemon::parse(line).or(notes.daemon),
        }
    }
    notes
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEEPER: &str = include_str!("../../engine/rootfs/intentic-engine");

    #[test]
    fn a_running_engine_is_handed_over_only_within_one_docker_release() {
        let dockerd = |said, next| can_hand_over(said, Daemon::Dockerd, next);
        assert!(dockerd("true 29.9.0\n", "29.9.3"));
        assert!(dockerd("true 29.9.0", "29.9.0"));
        assert!(!dockerd("true 29.9.0", "29.10.0"));
        assert!(!dockerd("true 28.9.0", "29.9.0"));
        // An older keeper's dockerd, swarm mode, or a daemon.json of the person's own.
        assert!(!dockerd("false 29.9.0", "29.9.0"));
        assert!(!dockerd("", "29.9.0"));
        assert!(!dockerd("true dev", "dev"));
    }

    #[test]
    fn engined_is_handed_over_whatever_docker_version_it_answers_as() {
        assert!(can_hand_over("true 28.0.0", Daemon::Engined, "29.9.0"));
        assert!(!can_hand_over("false 28.0.0", Daemon::Engined, "29.9.0"));
        assert!(!can_hand_over("", Daemon::Engined, "29.9.0"));
    }

    #[test]
    fn the_keepers_notes_name_its_network_and_a_disk_that_can_only_be_read() {
        let older = keeper_notes("isolated\n");
        assert_eq!(older.network.as_deref(), Some("isolated"));
        assert_eq!((older.disk_read_only, older.daemon), (false, None));
        let notes = keeper_notes("shared\n/var/lib/docker\nengined\n");
        assert_eq!(notes.network.as_deref(), Some("shared"));
        assert_eq!(
            (notes.disk_read_only, notes.daemon),
            (true, Some(Daemon::Engined))
        );
        assert_eq!(keeper_notes(""), KeeperNotes::default());
    }

    #[test]
    fn the_keeper_answers_the_signals_and_files_ic_uses() {
        for part in [
            r#"STATE="/run/intentic-engine""#,
            r#"echo "$$" >"$STATE/keeper.pid""#,
            r#"exec 9>"$STATE/keeper.lock""#,
            r#"echo "$at" >"$STATE/read-only""#,
            r#"echo "$DAEMON" >"$STATE/daemon""#,
            "trap 'hand_over' USR1",
            r#"trap 'end_dockerd_in_order "$DOCKERD""#,
        ] {
            assert!(KEEPER.contains(part), "{part}");
        }
        // A signal ignored as the keeper execs the next one cannot be trapped by it: the second handover would hang.
        assert!(!KEEPER.contains("trap '' USR1"));
    }

    #[test]
    fn nothing_the_keeper_leaves_running_holds_its_lock() {
        // `<function> 9>&- &` keeps a copy of fd 9 in the function's shell: the loops go through `background`.
        let held: Vec<&str> = KEEPER
            .lines()
            .filter(|line| {
                line.contains("9>&-")
                    && line
                        .split_whitespace()
                        .next()
                        .is_some_and(|word| KEEPER.contains(&format!("\n{word}() {{")))
            })
            .collect();
        assert_eq!(held, Vec::<&str>::new());
    }
}
