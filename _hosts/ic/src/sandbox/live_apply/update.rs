use std::collections::BTreeMap;
use std::io::Write;
use std::process::Stdio;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::applied::{self, Applied};
use super::decide::Image;
use super::update_decide::{
    believed_moves, destinations, frozen_daemon, last_mark, qualify, switch_script, Facts, Own,
    Plan, Route, DAEMON_PID, MARKER_PATH, STAGE_PREFIX,
};
use super::whiteout::{self, Protected};
use super::{check_tools, env_entries, exec_args, export, inspect_image};
use intentic_ic_client::UpdateStage;

use crate::contract::{self, RunRequest, Seed};
use crate::docker;
use crate::health;
use crate::logfile::Log;
use crate::sandbox::{copied, now_ms};
use crate::ui;

/* AN UPDATE PUT INTO THE RUNNING SANDBOX, WITHOUT RECREATING ITS CONTAINER (2026-12-09).

`ic sandbox update` swaps the container onto the new release: it stops it, sets it aside and starts a new one, which ends
every process the sandbox runs (its terminals, its desktop and browser, its services, its agents' turns) and the
container's own changes since it started. Most releases change only the image's per-commit stage (the daemon, the CLI,
netd, the extensions' code: the `runtime` stage of the core Dockerfile), and for those the update now goes into the
container it has, when update_decide.rs says it can:

1. the release is pulled, its environment built, its state conversions checked and the rollback pins written exactly as
   for a swap (recreate.rs), so the build of record is the same and the next recreate runs it;
2. the per-commit paths are streamed out of the new build (a throwaway `docker run --rm` of it, `tar`), and unpacked by
   GNU tar inside the container into a staging directory of its own, owners, modes and hard links kept. Nothing the
   sandbox uses changes, so a full disk or a broken stream stops here and the update recreates the container instead;
3. one short script then freezes the daemon (`kill -STOP`), replaces each path with its staged copy and writes a marker
   (`/var/lib/intentic/live-update.json`) saying it is done, with the run-line values the update moves (the rollback
   target, the base's digest) for the new daemon to read;
4. the daemon is restarted under netd (`kill -KILL`, which netd answers by starting it again in a second, while every
   port, the tunnel, the terminals and the desktop stay up), or, when the release changes what the container itself
   starts with (netd, or the entrypoint script), the container is restarted (`docker restart`: the same container,
   mounts, environment and files, every process started again);
5. the new daemon is waited for as a swap's new container is (it answers, then commits its state journal). One that
   does not come up has the previous build's paths put back the same way and is restarted onto them; the update ends
   with the sandbox on the version it had, and says why.

The probation watch then judges the update as it judges a swap. There is no parked container to put back: its way back
is a rollback onto the pin the update left, which recreates the container from the previous build.

A build from a checkout (`ic sandbox dev`) goes in the same way. The container of such a sandbox has the checkout's
compiled trees mounted over the image's copies of them, which the build has just compiled again: those mounts stay, and
what lies around them is replaced. The daemon's restart then runs both. A mounted tree that was deleted and made again by
the build is still the deleted one in the container, until a restart of the container mounts it afresh. */

/// How long the daemon netd restarts may take to start again before the wait gives up on it.
const DAEMON_START: Duration = Duration::from_secs(90);

/// What restarting the new release takes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Restart {
    /// The daemon alone, under netd: everything else in the container keeps running.
    Daemon,
    /// The container (`docker restart`), because the release changes what it starts with: why.
    Container(String),
}

impl Restart {
    fn word(&self) -> &'static str {
        match self {
            Restart::Daemon => "daemon",
            Restart::Container(_) => "container",
        }
    }
}

/// What the update reads before it decides.
pub(crate) struct Ask<'a> {
    pub slug: &'a str,
    pub container: &'a str,
    /// The image a recreate would run (its tag), and the build the container's files are now (an id), when known.
    pub target: &'a str,
    pub running_id: Option<&'a str>,
    pub running_hash: Option<&'a str>,
    pub new_hash: Option<&'a str>,
    pub shape_waiting: bool,
    pub request: &'a RunRequest<'a>,
    pub env_nul: &'a [u8],
    pub unsupported: &'a [String],
    pub seeds: &'a [Seed],
    /// The run line the release answered (`run_command`), and the whole line a recreate would run.
    pub new_line: &'a [String],
    pub argv: &'a [String],
    /// The checkout's trees a sandbox built from one mounts over the image's (`source:/dest[:options]`); empty for a
    /// published release.
    pub checkout: &'a [String],
    pub log: &'a Log,
}

/// An update ready to go into the container: decided, and the new release's paths staged inside it.
pub(crate) struct Ready {
    pub plan: Plan,
    pub restart: Restart,
    pub new: Image,
    stage: String,
    /// The build whose files the container has now: the way back.
    running: Image,
    created_id: String,
    previous_marker: Option<String>,
    previous_applied: Option<Applied>,
}

/// Why the update did not take.
#[derive(Debug)]
pub(crate) enum Failed {
    /// The previous release's paths are back and its daemon runs: why the new one was given up on.
    Restored(String),
    /// The previous release's paths are back whole, and its daemon does not come up on them either.
    Silent(String),
    /// The previous release's paths could not be put back: the container holds part of each, and only a recreate from
    /// the build it left puts every file right.
    Broken(String),
}

fn container_mounts(container: &str) -> Vec<String> {
    docker::inspect(container, "{{range .Mounts}}{{.Destination}}\n{{end}}")
        .unwrap_or_default()
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(str::to_string)
        .collect()
}

fn container_labels(container: &str) -> BTreeMap<String, String> {
    docker::inspect(container, "{{json .Config.Labels}}")
        .and_then(|json| serde_json::from_str::<Option<BTreeMap<String, String>>>(&json).ok())
        .flatten()
        .unwrap_or_default()
}

fn exec_text(container: &str, script: &str) -> Option<String> {
    docker::try_capture(&exec_args(container, false, &["sh", "-c", script]))
}

/// Runs `each` on every path in the container's shell, as `$p`, and answers the line it prints for each.
fn for_each(
    container: &str,
    paths: &[String],
    each: &str,
) -> std::result::Result<Vec<String>, String> {
    let script = format!("for p; do {each}; done");
    let mut args = exec_args(container, false, &["sh", "-c", &script, "sh"]);
    args.extend(paths.iter().map(String::as_str));
    let lines: Vec<String> = docker::try_capture(&args)
        .unwrap_or_default()
        .lines()
        .map(str::to_string)
        .collect();
    if lines.len() != paths.len() {
        return Err("the sandbox did not answer a command run in it".to_string());
    }
    Ok(lines)
}

/// The checkout's trees, with where each mount is in the container.
fn mounted_trees(container: &str, specs: &[String]) -> std::result::Result<Vec<Own>, String> {
    let asked = destinations(specs.iter().map(String::as_str));
    if asked.is_empty() {
        return Ok(Vec::new());
    }
    let said = for_each(container, &asked, LEADS_TO)?;
    Ok(asked
        .into_iter()
        .zip(said)
        .map(|(asked, said)| {
            let (at, link) = said.split_once('\t').unwrap_or((&said, ""));
            Own {
                asked,
                at: at.to_string(),
                link: (!link.is_empty()).then(|| link.to_string()),
            }
        })
        .collect())
}

/// Where `$p` leads, and past a tab the first link on the way there (none: nothing).
const LEADS_TO: &str = r#"q="$p"; l=; while [ -n "${q%/*}" ]; do if [ -L "$q" ]; then l="$q"; fi; q="${q%/*}"; done; printf '%s\t%s\n' "$(realpath -m -- "$p")" "$l""#;

/// The first of the checkout's trees that the new build keeps elsewhere than the running one, where its mount would be
/// over nothing: pnpm names a package's folder by what it depends on.
fn moved_tree(
    container: &str,
    stage: &str,
    own: &[&Own],
) -> std::result::Result<Option<String>, String> {
    if own.is_empty() {
        return Ok(None);
    }
    let paths: Vec<String> = own
        .iter()
        .map(|one| format!("{stage}{}", one.asked))
        .collect();
    let staged = for_each(container, &paths, "realpath -m -- \"$p\"")?;
    Ok(own
        .iter()
        .zip(staged)
        .find(|(one, staged)| *staged != format!("{stage}{}", one.at))
        .map(|(one, _)| one.asked.clone()))
}

/// How the staged release is started: as its own files ask (`restart_needed`), and with the container when a tree of the
/// checkout has to be mounted again. Err is why it cannot go in after all.
fn restart_for(
    container: &str,
    stage: &str,
    new: &Image,
    plan: &Plan,
    own: &[Own],
    mountinfo: &str,
) -> std::result::Result<Restart, String> {
    let kept: Vec<&Own> = own
        .iter()
        .filter(|one| plan.kept.contains(&one.at))
        .collect();
    if let Some(path) = moved_tree(container, stage, &kept)? {
        return Err(format!(
            "the new build has another folder where the checkout's {path} is mounted, and only a new container mounts it there"
        ));
    }
    let restart = restart_needed(container, stage, new, &plan.roots)?;
    let deleted = whiteout::deleted_points(mountinfo);
    Ok(match plan.kept.iter().find(|path| deleted.contains(path)) {
        Some(path) if restart == Restart::Daemon => Restart::Container(format!(
            "the checkout made {path} anew, which only a start mounts again"
        )),
        _ => restart,
    })
}

/// Decides, and when the update can go in, stages the new release's paths inside the container. Err is why the
/// container is recreated instead; nothing the sandbox uses has changed either way.
pub(crate) fn prepare(ask: &Ask) -> std::result::Result<Ready, String> {
    let container = ask.container;
    if docker::inspect(container, "{{.State.Running}}")
        .as_deref()
        .map(str::trim)
        != Some("true")
    {
        return Err("it is not running".to_string());
    }
    let created_id = docker::inspect(container, "{{.Image}}")
        .map(|id| id.trim().to_string())
        .ok_or("docker did not say which image it runs")?;
    let running_id = ask.running_id.unwrap_or(&created_id).to_string();
    let running = inspect_image(&running_id)
        .ok_or("the build it runs is no longer on this machine to compare the release with")?;
    let new = inspect_image(ask.target).ok_or("the new build cannot be inspected")?;
    let old_line = contract::run_command_asking(
        &running_id,
        ask.request,
        ask.env_nul,
        false,
        ask.unsupported,
        ask.seeds,
        ask.log,
    )
    .ok();
    let env = env_entries(container).map_err(|err| err.0)?;
    let mounts = container_mounts(container);
    let labels = container_labels(container);
    let mountinfo = docker::try_capture(&exec_args(
        container,
        false,
        &["cat", "/proc/self/mountinfo"],
    ))
    .ok_or("its mounts could not be read")?;
    let protected = Protected::new(
        whiteout::mount_points(&mountinfo)
            .iter()
            .map(String::as_str),
    );
    let own = mounted_trees(container, ask.checkout)?;
    let plan = match qualify(&Facts {
        running: &running,
        new: &new,
        running_hash: ask.running_hash,
        new_hash: ask.new_hash,
        hosted: docker::container_env_value(container, "SANDBOX_VM").as_deref() == Some("1"),
        shape_waiting: ask.shape_waiting,
        old_line: old_line.as_deref(),
        new_line: ask.new_line,
        argv: ask.argv,
        container_env: &env,
        container_mounts: &mounts,
        container_labels: &labels,
        protected: &protected,
        own: &own,
    }) {
        Route::Recreate(why) => return Err(why),
        Route::Live(plan) => plan,
    };
    ask.log.section("live update: the paths replaced");
    ask.log.line(&plan.roots.join(" "));
    if !plan.kept.is_empty() {
        ask.log.line(&format!(
            "around the checkout's own trees: {}",
            plan.kept.join(" ")
        ));
    }
    check_tools(container)?;
    if exec_text(container, "command -v pgrep").is_none_or(|said| said.trim().is_empty()) {
        return Err("the sandbox image lacks pgrep to find its daemon with".to_string());
    }
    // A path whose directory leads elsewhere (a link into a volume) would be replaced there, not in the container.
    let mut probe =
        "for p; do d=\"$(dirname \"$p\")\"; [ \"$(realpath -m \"$d\")\" = \"$d\" ] || echo \"$p\"; done"
            .to_string();
    probe.push_str("; true");
    let mut args = exec_args(container, false, &["sh", "-c", &probe, "sh"]);
    args.extend(plan.roots.iter().map(String::as_str));
    let linked =
        docker::try_capture(&args).ok_or("the sandbox did not answer a command run in it")?;
    if let Some(path) = linked.lines().map(str::trim).find(|line| !line.is_empty()) {
        return Err(format!(
            "{path} lies under a link to elsewhere in this sandbox, so the image's copy is not what it runs"
        ));
    }
    let previous_applied = applied::build_in(ask.slug, container)?;
    let previous_marker = exec_text(container, &format!("cat {MARKER_PATH} 2>/dev/null; true"))
        .filter(|text| !text.trim().is_empty());
    let stage = format!("{STAGE_PREFIX}{}", now_ms());
    ui::stage(UpdateStage::Check, "copying the new release's files into the sandbox beside the ones it runs (it keeps running meanwhile)…");
    stage_paths(container, &new.id, &stage, &plan.roots, ask.log)
        .map_err(|why| format!("the new release's files could not be unpacked beside it: {why}"))?;
    let restart = match restart_for(container, &stage, &new, &plan, &own, &mountinfo) {
        Ok(restart) => restart,
        Err(why) => {
            unstage(container, &stage);
            return Err(why);
        }
    };
    Ok(Ready {
        plan,
        restart,
        new,
        stage,
        running,
        created_id,
        previous_marker,
        previous_applied,
    })
}

/// Removes every staging directory an update left in `container`, best-effort.
pub(crate) fn clear_stages(container: &str) {
    docker::quiet(&exec_args(
        container,
        false,
        &[
            "sh",
            "-c",
            &format!("rm -rf --one-file-system {STAGE_PREFIX}*"),
        ],
    ));
}

/// Removes a staging directory, best-effort.
fn unstage(container: &str, stage: &str) {
    docker::quiet(&exec_args(
        container,
        false,
        &["rm", "-rf", "--one-file-system", stage],
    ));
}

/// Streams `roots` out of `image` into `stage` inside `container`: tar in a throwaway container of the image (no
/// network, as root), untarred by GNU tar inside the sandbox as root, owners, modes, extended attributes and hard links
/// kept. A path the image lacks is left out, and the switch-over then removes it.
fn stage_paths(
    container: &str,
    image: &str,
    stage: &str,
    roots: &[String],
    log: &Log,
) -> std::result::Result<(), String> {
    // A stage an interrupted update left behind is only ever its own leftovers.
    clear_stages(container);
    if !docker::ok(&exec_args(container, false, &["mkdir", "-p", stage])) {
        return Err(format!("could not make {stage} inside the sandbox"));
    }
    let pack = "cd / && for p; do if [ -e \"$p\" ] || [ -L \"$p\" ]; then printf '%s\\0' \"${p#/}\"; fi; done | tar -c -f - --null -T - --numeric-owner --xattrs --xattrs-include='*'";
    let mut source_args = vec![
        "run",
        "--rm",
        "--pull=never",
        "--network",
        "none",
        "--user",
        "0",
        "--entrypoint",
        "sh",
        image,
        "-c",
        pack,
        "sh",
    ];
    source_args.extend(roots.iter().map(String::as_str));
    let started = Instant::now();
    let mut source = docker::command(&source_args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|err| format!("could not run docker: {err}"))?;
    let source_err = export::drain(source.stderr.take());
    let stream = source.stdout.take().expect("piped stdout");
    let sink_args = exec_args(
        container,
        true,
        &[
            "tar",
            "-x",
            "-f",
            "-",
            "-C",
            stage,
            "--numeric-owner",
            "--same-owner",
            "-p",
            "--xattrs",
            "--xattrs-include=*",
        ],
    );
    let sink = docker::command(&sink_args)
        .stdin(Stdio::from(stream))
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn();
    let mut sink = match sink {
        Ok(sink) => sink,
        Err(err) => {
            let _ = source.kill();
            let _ = source.wait();
            unstage(container, stage);
            return Err(format!("could not run docker exec: {err}"));
        }
    };
    let sink_err = export::drain(sink.stderr.take());
    let sink_status = sink.wait();
    if sink_status
        .as_ref()
        .map_or(true, |status| !status.success())
    {
        let _ = source.kill();
    }
    let source_status = source.wait();
    let (said_out, said_in) = (
        source_err.join().unwrap_or_default(),
        sink_err.join().unwrap_or_default(),
    );
    log.section("live update: staging the new paths");
    log.line(&format!(
        "{} s; out of the image: {}; into the sandbox: {}",
        started.elapsed().as_secs(),
        said_out.trim(),
        said_in.trim()
    ));
    let failed = |status: &std::io::Result<std::process::ExitStatus>| {
        status.as_ref().map_or(true, |status| !status.success())
    };
    if failed(&source_status) || failed(&sink_status) {
        unstage(container, stage);
        return Err(format!(
            "{}{}",
            said_out.trim(),
            if said_in.trim().is_empty() {
                String::new()
            } else {
                format!(" / {}", said_in.trim())
            }
        ));
    }
    Ok(())
}

/// Whether the release changes what the container starts with: netd's binary (what it runs, `/proc/<netd>/exe`, which
/// reads the running copy even once its file was replaced) or the entrypoint script, when either lies under a path the
/// update replaces. The daemon alone is restarted otherwise.
fn restart_needed(
    container: &str,
    stage: &str,
    new: &Image,
    roots: &[String],
) -> std::result::Result<Restart, String> {
    let under = |path: &str| {
        roots
            .iter()
            .any(|root| path == root || path.starts_with(&format!("{root}/")))
    };
    let said = exec_text(
        container,
        "netd=\"$(pgrep -o -x intentic-netd || true)\"; [ -z \"$netd\" ] || echo \"$netd $(readlink \"/proc/$netd/exe\" | sed 's/ (deleted)$//')\"",
    )
    .ok_or("the sandbox did not answer a command run in it")?;
    let Some((pid, exe)) = said.trim().split_once(' ') else {
        return Ok(Restart::Container(
            "netd does not run in it, so the daemon cannot be restarted alone".to_string(),
        ));
    };
    let same = |running: &str, path: &str| {
        docker::ok(&exec_args(
            container,
            false,
            &["cmp", "-s", running, &format!("{stage}{path}")],
        ))
    };
    if under(exe) && !same(&format!("/proc/{pid}/exe"), exe) {
        return Ok(Restart::Container(format!(
            "the release changes netd ({exe}), which runs the container"
        )));
    }
    let entrypoint = new.config["Entrypoint"][0].as_str().unwrap_or_default();
    if entrypoint.starts_with('/') && under(entrypoint) && !same(entrypoint, entrypoint) {
        return Ok(Restart::Container(format!(
            "the release changes the entrypoint ({entrypoint}), which only a start runs"
        )));
    }
    Ok(Restart::Daemon)
}

/// The facts the commit writes down.
pub(crate) struct Commit<'a> {
    pub slug: &'a str,
    pub container: &'a str,
    pub target: &'a str,
    pub hash: Option<&'a str>,
    pub base_id: Option<&'a str>,
    /// When the update's swap record began: the marker names it, so the watch can tell this update's marker from an
    /// earlier one.
    pub at: u64,
    pub log: &'a Log,
}

/// The marker's JSON (sandbox-contract LiveUpdateSchema).
fn marker_json(ready: &Ready, commit: &Commit, state: &str) -> String {
    json!({
        "format": 1,
        "state": state,
        "at": commit.at,
        "image": commit.target,
        "imageId": ready.new.id,
        "from": ready.running.id,
        "created": ready.created_id,
        "baseId": commit.base_id,
        "hash": commit.hash,
        "restart": ready.restart.word(),
        "env": ready.plan.moved,
        "was": ready.plan.was,
    })
    .to_string()
}

/// Runs a switch-over script; Ok with its output when it got to its end, Err with how far it got and what it said.
fn switch(container: &str, script: &str, log: &Log) -> (String, std::result::Result<(), String>) {
    log.section("live update: switch-over script");
    log.line(script);
    let args = exec_args(container, true, &["sh", "-s"]);
    let child = docker::command(&args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn();
    let mut child = match child {
        Ok(child) => child,
        Err(err) => {
            return (
                String::new(),
                Err(format!("could not run docker exec: {err}")),
            )
        }
    };
    let errors = export::drain(child.stderr.take());
    let output = export::drain(child.stdout.take());
    let fed = child
        .stdin
        .take()
        .map(|mut stdin| stdin.write_all(script.as_bytes()))
        .unwrap_or(Ok(()));
    let status = child.wait();
    let said = output.join().unwrap_or_default();
    let complaint = errors.join().unwrap_or_default();
    log.line(&said);
    log.line(&complaint);
    let finished = last_mark(&said).as_deref() == Some("done");
    if fed.is_ok() && status.is_ok_and(|status| status.success()) && finished {
        (said, Ok(()))
    } else {
        let reached = last_mark(&said).unwrap_or_else(|| "before the first step".to_string());
        (
            said,
            Err(format!("it stopped at \"{reached}\": {}", complaint.trim())),
        )
    }
}

fn signal(container: &str, signal: &str, pid: u32) {
    docker::quiet(&exec_args(
        container,
        false,
        &["kill", signal, &pid.to_string()],
    ));
}

/// The daemon netd runs now, by pid.
fn daemon_pid(container: &str) -> Option<u32> {
    exec_text(container, &format!("{DAEMON_PID}; echo \"$node\""))
        .and_then(|said| said.trim().parse().ok())
}

/// Starts the release now in place: the daemon frozen at `frozen` killed for netd to start again, or the container
/// restarted.
fn restart(container: &str, how: &Restart, frozen: Option<u32>, log: &Log) {
    match how {
        Restart::Daemon => {
            log.section("live update: restarting the daemon under netd");
            match frozen {
                Some(pid) => signal(container, "-KILL", pid),
                None => log.line("no daemon was running: netd starts the new one by itself"),
            }
        }
        Restart::Container(why) => {
            log.section(&format!("live update: restarting the container ({why})"));
            if let Some(pid) = frozen {
                // Thawed, so it stops the orderly way when docker asks netd to stop.
                signal(container, "-CONT", pid);
            }
            docker::quiet(&["restart", "-t", "30", container]);
        }
    }
}

/// Waits for the daemon the restart started: a new one (not `frozen`), then answering and ready as a swap's new container
/// must be. Err says why it did not come up.
fn wait_up(
    container: &str,
    how: &Restart,
    frozen: Option<u32>,
    log: &Log,
) -> crate::util::Result<()> {
    if *how == Restart::Daemon {
        let started = Instant::now();
        // allow(product-polling): netd starts the daemon again on its own clock (a second's backoff, held while the sandbox stalls on memory) and says so to nobody; asked once a second, for DAEMON_START at most.
        loop {
            match daemon_pid(container) {
                Some(pid) if Some(pid) != frozen => break,
                _ if started.elapsed() > DAEMON_START => crate::util::bail!(
                    "netd did not start the daemon again within {} s",
                    DAEMON_START.as_secs()
                ),
                _ => std::thread::sleep(Duration::from_secs(1)),
            }
        }
    }
    // The container's own clock, which its log is stamped by: the crashes before this are not the new daemon's.
    let since = exec_text(container, "date +%s.%N")
        .map(|said| said.trim().to_string())
        .filter(|said| !said.is_empty())
        .unwrap_or_else(|| (crate::sandbox::now_ms() / 1000).to_string());
    health::wait_restarted(container, &since, log)
}

/// Puts the build the container ran before back, the same way the new one went in (staged, then switched while the
/// daemon is frozen), with the marker and the applied record as they were, and restarts onto it. `after` is what the new
/// build was given up on for, which a failure here goes on from.
fn put_back(ready: &Ready, commit: &Commit, after: &str) -> std::result::Result<(), Failed> {
    let broken = |why: String| Failed::Broken(format!("{after}; and going back: {why}"));
    let container = commit.container;
    let stage = format!("{STAGE_PREFIX}{}", now_ms());
    stage_paths(
        container,
        &ready.running.id,
        &stage,
        &ready.plan.roots,
        commit.log,
    )
    .map_err(broken)?;
    let script = switch_script(
        &stage,
        &ready.plan.roots,
        &ready.plan.kept,
        &marker_json(ready, commit, "switching"),
        ready.previous_marker.as_deref().map(str::trim),
    );
    let (said, done) = switch(container, &script, commit.log);
    done.map_err(broken)?;
    match &ready.previous_applied {
        Some(before) => {
            let _ = applied::write(commit.slug, before);
        }
        None => applied::forget(commit.slug),
    }
    let frozen = frozen_daemon(&said);
    restart(container, &ready.restart, frozen, commit.log);
    wait_up(container, &ready.restart, frozen, commit.log).map_err(|err| {
        Failed::Silent(format!(
            "{after}; and going back: the previous release's files are back, but its daemon does not come up either: {}",
            err.0
        ))
    })
}

/// Puts the staged release in place and restarts onto it, then waits for it. Every way out leaves the container on a
/// whole release: the new one, or the previous one put back (`Failed::Restored`), unless putting it back failed too.
pub(crate) fn carry_out(ready: &Ready, commit: &Commit) -> std::result::Result<(), Failed> {
    let container = commit.container;
    ui::stage(
        UpdateStage::Swap,
        "putting the new release's files in place…",
    );
    let script = switch_script(
        &ready.stage,
        &ready.plan.roots,
        &ready.plan.kept,
        &marker_json(ready, commit, "switching"),
        Some(&marker_json(ready, commit, "done")),
    );
    let (said, switched) = switch(container, &script, commit.log);
    let frozen = frozen_daemon(&said);
    if let Err(why) = switched {
        ui::warn(&format!(
            "putting the new files in place stopped ({why}); putting the previous release's back…"
        ));
        put_back(ready, commit, &why)?;
        return Err(Failed::Restored(format!(
            "putting its files in place failed: {why}"
        )));
    }
    let record = Applied {
        container: docker::inspect(container, "{{.Id}}")
            .map(|id| id.trim().to_string())
            .unwrap_or_default(),
        image: commit.target.to_string(),
        image_id: ready.new.id.clone(),
        hash: commit.hash.map(str::to_string),
        from_image: Some(ready.created_id.clone()),
        base_id: commit.base_id.map(str::to_string),
        at: now_ms(),
    };
    if let Err(err) = applied::write(commit.slug, &record) {
        ui::warn(&format!(
            "the new release is in place, but ic could not note it ({err}): until the sandbox is next recreated, ic may read it as running the release before."
        ));
    }
    match &ready.restart {
        Restart::Daemon => ui::stage(
            UpdateStage::Swap,
            "restarting the sandbox's daemon onto the new release…",
        ),
        Restart::Container(why) => ui::stage(
            UpdateStage::Swap,
            &format!("restarting the sandbox's container onto the new release: {why}…"),
        ),
    }
    restart(container, &ready.restart, frozen, commit.log);
    ui::stage(
        UpdateStage::Swap,
        "waiting for the sandbox daemon to come up…",
    );
    if let Err(crate::util::Fail(why)) = wait_up(container, &ready.restart, frozen, commit.log) {
        commit.log.section(&format!("container logs ({container})"));
        docker::logs_into(container, "500", commit.log);
        ui::warn("the new release did not come up; putting the previous release's files back…");
        put_back(ready, commit, &why)?;
        return Err(Failed::Restored(why));
    }
    Ok(())
}

/// `container`'s environment (NUL-separated `NAME=VALUE`) with the values a finished live update moved in place of the
/// ones it was created with (update_decide.rs `believed_moves`), for what renders the sandbox's run line from it.
pub(crate) fn with_moved_env(container: &str, env: &[u8]) -> Vec<u8> {
    let entries: Vec<String> = String::from_utf8_lossy(env)
        .split('\0')
        .filter(|entry| !entry.is_empty())
        .map(str::to_string)
        .collect();
    let marker = read_marker(container).ok().flatten();
    let moved = believed_moves(marker.as_deref(), &entries);
    if moved.is_empty() {
        return env.to_vec();
    }
    let mut out: Vec<String> = entries
        .into_iter()
        .filter(|entry| {
            entry
                .split_once('=')
                .is_none_or(|(name, _)| !moved.contains_key(name))
        })
        .collect();
    out.extend(moved.iter().map(|(name, value)| format!("{name}={value}")));
    let mut bytes = out.join("\0").into_bytes();
    bytes.push(0);
    bytes
}

/// The marker in `container` read off its filesystem (`docker cp`, so a stopped container answers too). Fails when it
/// could not be told whether there is one.
pub(crate) fn read_marker(container: &str) -> crate::util::Result<Option<String>> {
    copied::text(container, MARKER_PATH)
}

/// An update whose switch-over finished and whose ic run was cut off before it restarted onto it (probation.rs): the
/// applied record written when it is missing, and the daemon restarted when it has not started since. Best-effort: the
/// probation's own look judges the rest.
pub(crate) fn finish_cut_off(slug: &str, container: &str, marker: &Value) {
    let container_id = docker::inspect(container, "{{.Id}}")
        .map(|id| id.trim().to_string())
        .unwrap_or_default();
    let named = |key: &str| {
        marker[key]
            .as_str()
            .filter(|value| !value.is_empty())
            .map(str::to_string)
    };
    if applied::of_container(slug, container)
        .ok()
        .flatten()
        .is_none_or(|was| Some(was.image_id) != named("imageId"))
    {
        if let (Some(image), Some(image_id)) = (named("image"), named("imageId")) {
            let _ = applied::write(
                slug,
                &Applied {
                    container: container_id,
                    image,
                    image_id,
                    hash: named("hash"),
                    from_image: named("created"),
                    base_id: named("baseId"),
                    at: now_ms(),
                },
            );
        }
    }
    let at = marker["at"].as_u64().unwrap_or(0);
    let started = crate::sandbox::probation::daemon_started(container);
    if started.is_some_and(|started| started >= at) {
        return;
    }
    if marker["restart"].as_str() == Some("container") {
        docker::quiet(&["restart", "-t", "30", container]);
    } else if let Some(pid) = daemon_pid(container) {
        signal(container, "-CONT", pid);
        signal(container, "-KILL", pid);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_restart_is_named_in_the_marker_by_its_kind() {
        assert_eq!(Restart::Daemon.word(), "daemon");
        assert_eq!(Restart::Container("netd".into()).word(), "container");
    }
}
