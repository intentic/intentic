use std::collections::BTreeMap;

use serde_json::Value;

use super::commit::sq;
use super::decide::{self, Image};
use super::whiteout::Protected;
use crate::sandbox::layered::{IMAGE_TOP_LABEL, TOOLS_LABEL};

/* WHETHER AN UPDATE CAN GO INTO THE RUNNING CONTAINER, decided from what Docker says of both builds, the run line the new
release asks for and the container as it runs. Pure; update.rs reads the facts and carries the answer out.

The sandbox image has two stages (the core Dockerfile's header): `tools`, the operating system, the CLIs and the packs,
and `runtime`, everything compiled per commit, which may write only its own paths (image-top.mjs lists them in the
image's `dev.intentic.image-top` label). A release whose `tools` stage is the one the sandbox runs (the same
`dev.intentic.tools` image) differs from it only in those paths. Then replacing them in the running container, each
with the new build's copy of it, gives the container the files a recreate from the new build would give it, as long as
nothing else a recreate would change has changed:

- the image's start settings and `ENV` (an image's `ENV` is fixed in a container for its life);
- the environment overlay this sandbox's base composes (its hash): the same recipe, so the files the container has from
  it are the ones a new build of it puts there;
- the run line: the new release must answer the same `docker run` for this sandbox that the build it runs answers, and
  that line must name nothing the container lacks (a mount, a label, an environment value), except the two values the
  update itself moves, the rollback target, the base's digest and the release channel, which the new daemon reads from
  the marker instead (`MOVED_ENV`, sandbox-contract LIVE_UPDATE_PATH);
- no shape saved for the next restart, which only a new container takes;
- none of the paths mounted from outside the container, but for the checkout's own compiled trees, which a sandbox built
  from a checkout mounts over the image's copy of them (dev-mounts.mjs): the build and the mounts come from the same
  checkout, so those stay as they are and everything around them is replaced (`Plan::kept`).

Anything else is recreated as before, and the reason is said. */

/// The run-line values an update moves without a new container: the new daemon takes them from the marker the switch-over
/// leaves (sandbox-contract LIVE_UPDATE_PATH), since the container's own environment cannot change. The channel is among
/// them because `connect` leaves it unset (the daemon reads unset as `stable`) and every update names it.
pub const MOVED_ENV: [&str; 3] = [
    "SANDBOX_PREVIOUS_IMAGE",
    "SANDBOX_BASE_DIGEST",
    "SANDBOX_CHANNEL",
];

/// The progress lines the switch-over prints.
pub const MARK: &str = "@intentic-update";

/// The marker the switch-over writes in the container's own filesystem, first saying it is under way and last that it is
/// done: it lives exactly as long as the files it describes (a recreate starts from an image again). Read by the daemon
/// for the moved values and by the probation watch to finish an update that was cut off.
pub const MARKER_PATH: &str = "/var/lib/intentic/live-update.json";

/// Where the new trees are unpacked, on the container's own root filesystem, beside nothing the sandbox uses.
pub const STAGE_PREFIX: &str = "/.intentic-live-update.";

/// Shell lines setting `netd` to netd's pid and `node` to the daemon it runs (empty when there is none).
pub const DAEMON_PID: &str = "netd=\"$(pgrep -o -x intentic-netd || true)\"; node=\"\"; if [ -n \"$netd\" ]; then node=\"$(pgrep -P \"$netd\" -f 'dist/main[.]js' | head -n 1 || true)\"; fi";

/// A tree of the checkout mounted over the image's copy of it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Own {
    /// Where the run line mounts it.
    pub asked: String,
    /// Where that is in the container, the links on the way followed: a package's folder is a link into pnpm's store.
    pub at: String,
    /// The first link on the way, when there is one. It stays in its place through the switch-over: a `docker cp` into the
    /// container (ic's own progress file goes in by one, every few seconds) has Docker make every folder something is
    /// mounted at that it cannot find, and with the link gone for a moment it made a folder where the link goes.
    pub link: Option<String>,
}

/// The paths a live update replaces, with the run-line values it moves.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Plan {
    pub roots: Vec<String>,
    /// The checkout's own trees mounted under a root (`Own::at`), left alone with the folders and links that lead to them.
    pub kept: Vec<String>,
    /// Each moved value's new value, and what the container was created with (None: unset).
    pub moved: BTreeMap<String, String>,
    pub was: BTreeMap<String, Option<String>>,
}

/// What to do with an update.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Route {
    Live(Plan),
    /// Recreate the container, for this reason.
    Recreate(String),
}

/// What the decision reads.
pub struct Facts<'a> {
    /// The build the container's files are now (a live update's or apply's, else the one it was created from).
    pub running: &'a Image,
    pub new: &'a Image,
    /// The environment overlay's hash the container runs, and the one the new release composes; None for a stock image.
    pub running_hash: Option<&'a str>,
    pub new_hash: Option<&'a str>,
    /// A hosted machine (SANDBOX_VM=1).
    pub hosted: bool,
    /// A shape is saved for the next restart.
    pub shape_waiting: bool,
    /// The run line the build the container runs answers for this sandbox, and the one the new release answers, both
    /// for the same request; None when the running build could not answer.
    pub old_line: Option<&'a [String]>,
    pub new_line: &'a [String],
    /// The whole line a recreate would run (ic's own stamps added), compared with the container below.
    pub argv: &'a [String],
    pub container_env: &'a [String],
    pub container_mounts: &'a [String],
    pub container_labels: &'a BTreeMap<String, String>,
    pub protected: &'a Protected,
    /// The checkout's trees this run's line mounts; none but for a sandbox built from a checkout.
    pub own: &'a [Own],
}

fn label<'a>(image: &'a Image, name: &str) -> Option<&'a str> {
    image.config["Labels"][name]
        .as_str()
        .map(str::trim)
        .filter(|value| !value.is_empty())
}

/// The paths an image's per-commit stage writes, off its image-top label (image-top.mjs `touches`). Pure.
pub fn touches(image: &Image) -> Option<Vec<String>> {
    let top: Value = serde_json::from_str(label(image, IMAGE_TOP_LABEL)?).ok()?;
    if top["format"].as_u64() != Some(1) {
        return None;
    }
    let paths: Vec<String> = top["touches"]
        .as_array()?
        .iter()
        .filter_map(Value::as_str)
        .map(str::to_string)
        .collect();
    (!paths.is_empty()).then_some(paths)
}

/// Every path either build's per-commit stage writes, absolute, none under another. Pure.
pub fn roots(old: &[String], new: &[String]) -> Vec<String> {
    let mut all: Vec<String> = old
        .iter()
        .chain(new)
        .map(|path| {
            let trimmed = path.trim().trim_end_matches('/');
            if trimmed.is_empty() {
                "/".to_string()
            } else {
                trimmed.to_string()
            }
        })
        .filter(|path| path.starts_with('/'))
        .collect();
    all.sort();
    all.dedup();
    all.iter()
        .filter(|path| {
            !all.iter().any(|other| {
                other != *path && (other == "/" || path.starts_with(&format!("{other}/")))
            })
        })
        .cloned()
        .collect()
}

/// The `-e NAME=VALUE` values of a docker run argv, the last of each name, as docker keeps it. Pure.
pub fn run_env(argv: &[String]) -> BTreeMap<String, String> {
    let mut env = BTreeMap::new();
    for value in option_values(argv, &["-e", "--env"]) {
        if let Some((name, value)) = value.split_once('=') {
            env.insert(name.to_string(), value.to_string());
        }
    }
    env
}

/// The `--label k=v` values of a docker run argv. Pure.
pub fn run_labels(argv: &[String]) -> BTreeMap<String, String> {
    option_values(argv, &["-l", "--label"])
        .into_iter()
        .map(|value| match value.split_once('=') {
            Some((key, value)) => (key.to_string(), value.to_string()),
            None => (value.to_string(), String::new()),
        })
        .collect()
}

/// Where each `-v` of a docker run argv is mounted in the container. Pure.
pub fn run_mounts(argv: &[String]) -> Vec<String> {
    destinations(option_values(argv, &["-v", "--volume"]))
}

/// Where each mount (`source:/dest[:options]`) goes in the container. A Windows source (`C:\…:/dest`) has a drive
/// letter before its first colon. Pure.
pub fn destinations<'a>(specs: impl IntoIterator<Item = &'a str>) -> Vec<String> {
    specs
        .into_iter()
        .filter_map(|spec| {
            let parts: Vec<&str> = spec.split(':').collect();
            let skip = if parts.first().is_some_and(|part| part.len() == 1) {
                2
            } else {
                1
            };
            parts
                .get(skip)
                .filter(|dest| dest.starts_with('/'))
                .map(|dest| dest.trim_end_matches('/').to_string())
        })
        .collect()
}

fn option_values<'a>(argv: &'a [String], names: &[&str]) -> Vec<&'a str> {
    let mut found = Vec::new();
    let mut at = 0;
    while at < argv.len() {
        let arg = argv[at].as_str();
        if names.contains(&arg) {
            if let Some(value) = argv.get(at + 1) {
                found.push(value.as_str());
            }
            at += 2;
            continue;
        }
        if let Some(value) = names
            .iter()
            .filter(|name| name.starts_with("--"))
            .find_map(|name| arg.strip_prefix(&format!("{name}=")))
        {
            found.push(value);
        }
        at += 1;
    }
    found
}

/// The first place two run lines differ, in words. Pure.
fn first_difference(old: &[String], new: &[String]) -> String {
    let at = old
        .iter()
        .zip(new)
        .position(|(was, now)| was != now)
        .unwrap_or(old.len().min(new.len()));
    match (old.get(at), new.get(at)) {
        (Some(was), Some(now)) => format!("{was} becomes {now}"),
        (Some(was), None) => format!("it drops {was}"),
        (None, Some(now)) => format!("it adds {now}"),
        (None, None) => "the same line".to_string(),
    }
}

fn pairs(entries: &[String]) -> BTreeMap<&str, &str> {
    entries
        .iter()
        .filter_map(|entry| entry.split_once('='))
        .collect()
}

/// The decision. Pure.
pub fn qualify(facts: &Facts) -> Route {
    let recreate = |why: &str| Route::Recreate(why.to_string());
    if facts.hosted {
        return recreate("a hosted sandbox's image is the platform's to change");
    }
    let (Some(was_tools), Some(now_tools)) = (
        label(facts.running, TOOLS_LABEL),
        label(facts.new, TOOLS_LABEL),
    ) else {
        return recreate("the build it runs is from before images named their tools stage, so what the release changed cannot be told apart");
    };
    if was_tools != now_tools {
        return recreate("the release changes the operating system and tools under the daemon (the image's tools stage), which come only with a new container");
    }
    let (Some(was_top), Some(now_top)) = (touches(facts.running), touches(facts.new)) else {
        return recreate(
            "one of the two builds does not list the paths its per-commit stage writes",
        );
    };
    for (field, words) in decide::START_FIELDS
        .iter()
        .copied()
        .chain([("ExposedPorts", "the ports it declares")])
    {
        if decide::settled(&facts.running.config[field])
            != decide::settled(&facts.new.config[field])
        {
            return Route::Recreate(format!(
                "the release changes {words}, which only a new container takes"
            ));
        }
    }
    let (was_entries, now_entries) = (facts.running.env(), facts.new.env());
    let (was_env, now_env) = (pairs(&was_entries), pairs(&now_entries));
    let changed: Vec<&str> = was_env
        .keys()
        .chain(now_env.keys())
        .filter(|name| was_env.get(*name) != now_env.get(*name))
        .copied()
        .collect::<std::collections::BTreeSet<_>>()
        .into_iter()
        .collect();
    if !changed.is_empty() {
        return Route::Recreate(format!(
            "the release changes the image's environment ({}), which a container keeps for its life",
            changed.join(", ")
        ));
    }
    if facts.running_hash != facts.new_hash {
        return recreate("the release composes a different environment for this sandbox, which is built into a new container");
    }
    if facts.shape_waiting {
        return recreate("a shape is saved for its next restart, which only a new container takes");
    }
    let Some(old_line) = facts.old_line else {
        return recreate(
            "the build it runs could not say how it starts this sandbox, to compare the release with",
        );
    };
    if old_line != facts.new_line {
        return Route::Recreate(format!(
            "the release starts its container differently ({})",
            first_difference(old_line, facts.new_line)
        ));
    }
    for mount in run_mounts(facts.argv) {
        if !facts
            .container_mounts
            .iter()
            .any(|have| have.trim_end_matches('/') == mount)
        {
            return Route::Recreate(format!(
                "this update also mounts {mount} into the sandbox, which only a new container can"
            ));
        }
    }
    for (key, value) in run_labels(facts.argv) {
        if facts.container_labels.get(&key) != Some(&value) {
            return Route::Recreate(format!(
                "this update also labels the container {key}, which only a new container takes"
            ));
        }
    }
    let have = pairs(facts.container_env);
    let mut moved = BTreeMap::new();
    let mut was = BTreeMap::new();
    for (name, value) in run_env(facts.argv) {
        let had = have.get(name.as_str()).copied();
        if had == Some(value.as_str()) {
            continue;
        }
        if MOVED_ENV.contains(&name.as_str()) {
            was.insert(name.clone(), had.map(str::to_string));
            moved.insert(name, value);
            continue;
        }
        return Route::Recreate(format!(
            "this update changes {name} in the sandbox's environment, which a container keeps for its life"
        ));
    }
    // The other way round: a value the container was started with (beyond its image's own) that this run line no longer
    // gives, which a new container would go without.
    let given: std::collections::BTreeSet<String> = run_env(facts.argv).into_keys().collect();
    for (name, value) in &have {
        if was_env.get(name) != Some(value) && !given.contains(*name) {
            return Route::Recreate(format!(
                "the sandbox was started with {name}, which this update no longer gives it, and only a new container goes without it"
            ));
        }
    }
    let roots = roots(&was_top, &now_top);
    let mut kept = Vec::new();
    for root in &roots {
        // Never a top-level directory whole (image-top.mjs refuses those too): tools and a recipe write there as well.
        if root.matches('/').count() < 2 {
            return Route::Recreate(format!(
                "the per-commit stage names {root} whole, which tools and the environment share"
            ));
        }
        let relative = root.trim_start_matches('/');
        let mounted_over = || {
            Route::Recreate(format!(
                "{root} is mounted from outside the container here, so the image's copy is not what the sandbox runs"
            ))
        };
        if facts.protected.covers(relative) {
            return mounted_over();
        }
        for one in facts.protected.under(relative) {
            let path = format!("/{one}");
            // Something mounted inside one of the checkout's trees stays with the tree.
            if facts.own.iter().any(|own| lies_under(&path, &own.at)) {
                continue;
            }
            let Some(own) = facts.own.iter().find(|own| own.at == path) else {
                return mounted_over();
            };
            kept.extend(
                own.link
                    .iter()
                    .filter(|link| lies_under(link, root))
                    .cloned(),
            );
            kept.push(path);
        }
    }
    Route::Live(Plan {
        roots,
        kept,
        moved,
        was,
    })
}

/// Whether `path` lies strictly under `dir`.
fn lies_under(path: &str, dir: &str) -> bool {
    path.strip_prefix(dir)
        .is_some_and(|rest| rest.starts_with('/'))
}

/// The switch-over, as one script run inside the container: the marker saying it is under way, the daemon frozen
/// (`kill -STOP`, so it loads nothing from a tree half replaced), each root removed and the staged copy linked into its
/// place (`cp -al`: names only, the bytes were unpacked beside it), the staging directory removed, and the marker written
/// done. A root with something in `kept` is replaced around it (`around`). It leaves the daemon frozen: the caller
/// restarts it. `begun` and `done` are the marker's two contents; a None `done` removes the marker (going back to a
/// container no update touched). Pure.
pub fn switch_script(
    stage: &str,
    roots: &[String],
    kept: &[String],
    begun: &str,
    done: Option<&str>,
) -> String {
    let tmp = format!("{MARKER_PATH}.tmp");
    let dir = MARKER_PATH.rsplit_once('/').map_or("/", |(dir, _)| dir);
    let mut lines = vec![
        "set -eu".to_string(),
        format!("mkdir -p {}", sq(dir)),
        format!("printf '%s\\n' {} > {}", sq(begun), sq(&tmp)),
        format!("mv -f {} {}", sq(&tmp), sq(MARKER_PATH)),
        // The daemon netd runs (its child running main.js), frozen for the few seconds below. netd, not PID 1: a container
        // run with `--init` has docker's init there.
        DAEMON_PID.to_string(),
        format!("echo \"{MARK} daemon ${{node:-none}}\""),
        "if [ -n \"$node\" ]; then kill -STOP \"$node\" 2>/dev/null || true; fi".to_string(),
    ];
    for root in roots {
        let staged = format!("{stage}{root}");
        let parent = root.rsplit_once('/').map_or("/", |(parent, _)| parent);
        lines.push(format!("echo {}", sq(&format!("{MARK} placing {root}"))));
        let inside: Vec<&str> = kept
            .iter()
            .map(String::as_str)
            .filter(|path| lies_under(path, root))
            .collect();
        if !inside.is_empty() {
            lines.extend(around(stage, root, &inside));
            continue;
        }
        lines.push(format!("rm -rf --one-file-system -- {}", sq(root)));
        lines.push(format!(
            "if [ -e {s} ] || [ -L {s} ]; then mkdir -p -- {p} && cp -a -l -- {s} {r}; fi",
            s = sq(&staged),
            p = sq(if parent.is_empty() { "/" } else { parent }),
            r = sq(root)
        ));
    }
    lines.push(format!("rm -rf --one-file-system -- {}", sq(stage)));
    match done {
        Some(done) => {
            lines.push(format!("printf '%s\\n' {} > {}", sq(done), sq(&tmp)));
            lines.push(format!("mv -f {} {}", sq(&tmp), sq(MARKER_PATH)));
        }
        None => lines.push(format!("rm -f -- {}", sq(MARKER_PATH))),
    }
    lines.push(format!("echo {}", sq(&format!("{MARK} done"))));
    let mut script = lines.join("\n");
    script.push('\n');
    script
}

/// Replaces `root` around what is mounted in it (`inside`, absolute paths): a mount cannot be removed or moved from in
/// here, nor the folders that lead to it. Each of those folders is emptied of everything else, and the staged copy, less
/// its own copy of what is mounted, is linked into what is left, which also gives the folders its modes and owners.
fn around(stage: &str, root: &str, inside: &[&str]) -> Vec<String> {
    let folders = on_the_way(root, inside);
    let mut lines = Vec::new();
    for folder in &folders {
        let spared: String = folders
            .iter()
            .chain(inside)
            .filter_map(|path| path.strip_prefix(folder)?.strip_prefix('/'))
            .filter(|name| !name.contains('/'))
            .map(|name| format!("! -name {} ", sq(&literally(name))))
            .collect();
        lines.push(format!(
            "find {} -mindepth 1 -maxdepth 1 {spared}-exec rm -rf --one-file-system -- {{}} +",
            sq(folder)
        ));
    }
    for path in inside {
        lines.push(format!(
            "rm -rf --one-file-system -- {}",
            sq(&format!("{stage}{path}"))
        ));
    }
    let staged = sq(&format!("{stage}{root}"));
    lines.push(format!(
        "if [ -d {staged} ]; then cp -a -l -- {staged}/. {}/; fi",
        sq(root)
    ));
    lines
}

/// The folders from `root` down to each of `inside`, each once and before what lies in it.
fn on_the_way<'a>(root: &'a str, inside: &[&'a str]) -> Vec<&'a str> {
    let mut folders = vec![root];
    for path in inside {
        let below = root.len() + 1;
        folders.extend(
            path[below..]
                .match_indices('/')
                .map(|(at, _)| &path[..below + at]),
        );
    }
    folders.sort_unstable();
    folders.dedup();
    folders
}

/// A name as a `find -name` pattern that matches it alone.
fn literally(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    for c in name.chars() {
        if matches!(c, '\\' | '*' | '?' | '[') {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

/// The daemon pid the switch-over froze, off its first line. Pure.
pub fn frozen_daemon(stdout: &str) -> Option<u32> {
    stdout
        .lines()
        .find_map(|line| line.strip_prefix(&format!("{MARK} daemon ")))
        .and_then(|pid| pid.trim().parse().ok())
}

/// How far the switch-over got, off its last progress line. Pure.
pub fn last_mark(stdout: &str) -> Option<String> {
    stdout
        .lines()
        .filter_map(|line| line.strip_prefix(MARK))
        .map(|rest| rest.trim().to_string())
        .next_back()
}

/// Where an update recorded in the container stands, for the one whose swap began at `at`.
#[derive(Debug, Clone, PartialEq)]
pub enum Marked {
    /// No marker of this update: it stopped before the switch-over touched anything.
    NotBegun,
    /// The switch-over began and did not finish: the trees may be part old, part new.
    Switching,
    /// The switch-over finished: the trees are the new build's.
    Done(Value),
}

/// The marker's word on the update that began at `at`. Pure.
pub fn marked(marker: Option<&str>, at: u64) -> Marked {
    let Some(value) = marker.and_then(|text| serde_json::from_str::<Value>(text.trim()).ok())
    else {
        return Marked::NotBegun;
    };
    if value["at"].as_u64() != Some(at) {
        return Marked::NotBegun;
    }
    match value["state"].as_str() {
        Some("done") => Marked::Done(value),
        _ => Marked::Switching,
    }
}

/// The values a finished update moved, as the daemon believes them (sandbox `environment/live/live-update.ts`): only
/// from a `done` marker, and only where the container's own value (`env`, its `NAME=VALUE` entries) is the one the
/// marker says it moved from. What a reader of the container's environment takes over it. Pure.
pub fn believed_moves(marker: Option<&str>, env: &[String]) -> BTreeMap<String, String> {
    let Some(value) = marker.and_then(|text| serde_json::from_str::<Value>(text.trim()).ok())
    else {
        return BTreeMap::new();
    };
    if value["state"].as_str() != Some("done") {
        return BTreeMap::new();
    }
    let have = pairs(env);
    let mut moved = BTreeMap::new();
    for name in MOVED_ENV {
        let Some(now) = value["env"][name].as_str() else {
            continue;
        };
        let was = &value["was"][name];
        let matches = match was {
            Value::Null => value["was"].get(name).is_some() && !have.contains_key(name),
            Value::String(was) => have.get(name) == Some(&was.as_str()),
            _ => false,
        };
        if !matches {
            return BTreeMap::new();
        }
        moved.insert(name.to_string(), now.to_string());
    }
    moved
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_finished_updates_moved_values_are_believed_only_over_the_values_they_moved_from() {
        let env = strings(&["SANDBOX_PREVIOUS_IMAGE=old", "PATH=/usr/bin"]);
        let marker = json!({
            "state": "done",
            "env": { "SANDBOX_PREVIOUS_IMAGE": "new", "SANDBOX_CHANNEL": "stable", "NODE_OPTIONS": "x" },
            "was": { "SANDBOX_PREVIOUS_IMAGE": "old", "SANDBOX_CHANNEL": null, "NODE_OPTIONS": null },
        })
        .to_string();
        assert_eq!(
            believed_moves(Some(&marker), &env),
            BTreeMap::from([
                ("SANDBOX_CHANNEL".to_string(), "stable".to_string()),
                ("SANDBOX_PREVIOUS_IMAGE".to_string(), "new".to_string()),
            ])
        );
        let other = strings(&["SANDBOX_PREVIOUS_IMAGE=another"]);
        assert!(believed_moves(Some(&marker), &other).is_empty());
        let switching = marker.replace("\"done\"", "\"switching\"");
        assert!(believed_moves(Some(&switching), &env).is_empty());
        assert!(believed_moves(None, &env).is_empty());
    }

    fn top(paths: &[&str]) -> String {
        json!({ "format": 1, "prelude": "", "replay": "", "touches": paths }).to_string()
    }

    fn image(tools: &str, paths: &[&str], env: &[&str]) -> Image {
        Image {
            id: format!("sha256:{tools}-{}", paths.len()),
            layers: vec![],
            config: json!({
                "Entrypoint": ["/usr/local/bin/docker-entrypoint.sh"],
                "Cmd": null,
                "WorkingDir": "/work",
                "ExposedPorts": { "8787/tcp": {}, "22/tcp": {} },
                "Env": env,
                "Labels": { TOOLS_LABEL: tools, IMAGE_TOP_LABEL: top(paths) },
            }),
        }
    }

    fn strings(items: &[&str]) -> Vec<String> {
        items.iter().map(|item| item.to_string()).collect()
    }

    const PATHS: [&str; 5] = [
        "/opt/sandbox",
        "/opt/intentic-cli",
        "/usr/local/bin/intentic",
        "/etc/fileq",
        "/etc/fileq/ripgreprc",
    ];

    struct World {
        running: Image,
        new: Image,
        line: Vec<String>,
        argv: Vec<String>,
        env: Vec<String>,
        mounts: Vec<String>,
        labels: BTreeMap<String, String>,
        protected: Protected,
    }

    fn world() -> World {
        let line = strings(&[
            "run",
            "-d",
            "--name",
            "intentic-sandbox-lab",
            "-v",
            "intentic-work-lab:/work",
            "-v",
            "intentic-history-lab:/history",
            "-e",
            "SANDBOX_IMAGE=ghcr.io/intentic/sandbox:stable",
            "-e",
            "SANDBOX_PREVIOUS_IMAGE=intentic-sandbox-rollback-lab:new",
            "-e",
            "SANDBOX_BASE_DIGEST=sha256:new",
            "-e",
            "SANDBOX_CHANNEL=stable",
            "ghcr.io/intentic/sandbox:stable",
        ]);
        let mut argv = vec![
            "run".to_string(),
            "--label".to_string(),
            "dev.intentic.side=linux".to_string(),
        ];
        argv.extend(line[1..].iter().cloned());
        World {
            running: image("sha256:tools", &PATHS, &["PATH=/usr/bin", "LANG=C.utf8"]),
            new: image("sha256:tools", &PATHS, &["LANG=C.utf8", "PATH=/usr/bin"]),
            line,
            argv,
            env: strings(&[
                "PATH=/usr/bin",
                "SANDBOX_IMAGE=ghcr.io/intentic/sandbox:stable",
                "SANDBOX_PREVIOUS_IMAGE=intentic-sandbox-rollback-lab:old",
            ]),
            mounts: strings(&["/work", "/history/"]),
            labels: BTreeMap::from([("dev.intentic.side".to_string(), "linux".to_string())]),
            protected: Protected::new(["/work", "/history"]),
        }
    }

    fn route<'a>(world: &'a World, adjust: impl FnOnce(&mut Facts<'a>)) -> Route {
        let mut facts = Facts {
            running: &world.running,
            new: &world.new,
            running_hash: None,
            new_hash: None,
            hosted: false,
            shape_waiting: false,
            old_line: Some(&world.line),
            new_line: &world.line,
            argv: &world.argv,
            container_env: &world.env,
            container_mounts: &world.mounts,
            container_labels: &world.labels,
            protected: &world.protected,
            own: &[],
        };
        adjust(&mut facts);
        qualify(&facts)
    }

    fn refused(route: Route, words: &str) {
        match route {
            Route::Recreate(why) => assert!(why.contains(words), "{why}"),
            Route::Live(plan) => panic!("went live, expected a refusal naming {words}: {plan:?}"),
        }
    }

    #[test]
    fn a_release_that_changes_only_the_per_commit_stage_goes_in_live_and_moves_the_rollback_target_digest_and_channel(
    ) {
        let world = world();
        let Route::Live(plan) = route(&world, |_| {}) else {
            panic!("expected live");
        };
        assert_eq!(
            plan.roots,
            strings(&[
                "/etc/fileq",
                "/opt/intentic-cli",
                "/opt/sandbox",
                "/usr/local/bin/intentic"
            ])
        );
        assert_eq!(
            plan.moved,
            BTreeMap::from([
                ("SANDBOX_BASE_DIGEST".to_string(), "sha256:new".to_string()),
                ("SANDBOX_CHANNEL".to_string(), "stable".to_string()),
                (
                    "SANDBOX_PREVIOUS_IMAGE".to_string(),
                    "intentic-sandbox-rollback-lab:new".to_string()
                ),
            ])
        );
        assert_eq!(
            plan.was,
            BTreeMap::from([
                ("SANDBOX_BASE_DIGEST".to_string(), None),
                ("SANDBOX_CHANNEL".to_string(), None),
                (
                    "SANDBOX_PREVIOUS_IMAGE".to_string(),
                    Some("intentic-sandbox-rollback-lab:old".to_string())
                ),
            ])
        );
    }

    #[test]
    fn a_new_tools_stage_or_an_image_without_the_labels_is_recreated() {
        let mut world = world();
        world.new = image("sha256:other", &PATHS, &["PATH=/usr/bin", "LANG=C.utf8"]);
        refused(route(&world, |_| {}), "tools stage");
        world.new.config["Labels"] = json!({});
        refused(
            route(&world, |_| {}),
            "from before images named their tools stage",
        );
        let mut world = self::world();
        world.new.config["Labels"][IMAGE_TOP_LABEL] = json!("{\"format\":2}");
        refused(route(&world, |_| {}), "does not list the paths");
    }

    #[test]
    fn a_changed_start_setting_or_image_env_is_recreated() {
        let mut world = world();
        world.new.config["Entrypoint"] = json!(["/other"]);
        refused(route(&world, |_| {}), "its entrypoint");
        let mut world = self::world();
        world.new.config["ExposedPorts"] = json!({ "8787/tcp": {} });
        refused(route(&world, |_| {}), "the ports it declares");
        let mut world = self::world();
        world.new.config["Env"] = json!(["PATH=/usr/bin", "LANG=C.utf8", "NEW_TOOL=1"]);
        refused(route(&world, |_| {}), "image's environment (NEW_TOOL)");
    }

    #[test]
    fn a_recomposed_environment_a_saved_shape_or_a_hosted_machine_is_recreated() {
        let world = world();
        refused(
            route(&world, |facts| {
                facts.running_hash = Some("aaa");
                facts.new_hash = Some("bbb");
            }),
            "different environment",
        );
        assert!(matches!(
            route(&world, |facts| {
                facts.running_hash = Some("aaa");
                facts.new_hash = Some("aaa");
            }),
            Route::Live(_)
        ));
        refused(
            route(&world, |facts| facts.shape_waiting = true),
            "shape is saved",
        );
        refused(route(&world, |facts| facts.hosted = true), "hosted");
    }

    #[test]
    fn a_run_line_the_release_changes_or_one_that_adds_to_the_container_is_recreated() {
        let world = world();
        let mut other = world.line.clone();
        other.insert(2, "--init".to_string());
        refused(
            route(&world, |facts| facts.new_line = &other),
            "starts its container differently (--name becomes --init)",
        );
        refused(
            route(&world, |facts| facts.old_line = None),
            "could not say",
        );
        let mut keyed = world.argv.clone();
        keyed.insert(1, "-v".to_string());
        keyed.insert(
            2,
            "/home/me/.intentic/keys/at-rest-lab.key:/run/secrets/intentic-at-rest-key:ro"
                .to_string(),
        );
        refused(
            route(&world, |facts| facts.argv = &keyed),
            "mounts /run/secrets/intentic-at-rest-key",
        );
        let mut stamped = world.argv.clone();
        stamped.extend(["-e".to_string(), "HOST_PLATFORM=linux".to_string()]);
        refused(
            route(&world, |facts| facts.argv = &stamped),
            "changes HOST_PLATFORM",
        );
        let mut labelled = world.argv.clone();
        labelled.extend([
            "--label".to_string(),
            "dev.intentic.engine=intentic".to_string(),
        ]);
        refused(
            route(&world, |facts| facts.argv = &labelled),
            "labels the container dev.intentic.engine",
        );
        let mut dropped = world.argv.clone();
        let at = dropped
            .iter()
            .position(|arg| arg.starts_with("SANDBOX_IMAGE="))
            .unwrap();
        dropped.drain(at - 1..=at);
        refused(
            route(&world, |facts| facts.argv = &dropped),
            "started with SANDBOX_IMAGE, which this update no longer gives it",
        );
    }

    #[test]
    fn a_path_mounted_from_outside_is_recreated() {
        let mut world = world();
        world.protected = Protected::new(["/work", "/history", "/opt/sandbox/dist"]);
        refused(route(&world, |_| {}), "/opt/sandbox is mounted");
        world.protected = Protected::new(["/opt"]);
        refused(route(&world, |_| {}), "is mounted");
    }

    #[test]
    fn the_checkouts_own_trees_stay_mounted_and_anything_else_mounted_in_a_root_is_recreated() {
        const STORE: &str =
            "/opt/sandbox/node_modules/.pnpm/@intentic+base@1/node_modules/@intentic/base/dist";
        const LINK: &str = "/opt/sandbox/node_modules/@intentic/base";
        let tree = |asked: &str, at: &str| Own {
            asked: asked.to_string(),
            at: at.to_string(),
            link: (asked != at).then(|| LINK.to_string()),
        };
        let trees = [
            tree("/opt/sandbox/dist", "/opt/sandbox/dist"),
            tree("/opt/sandbox/node_modules/@intentic/base/dist", STORE),
        ];
        let mut mounted = vec![
            "/work",
            "/history",
            "/opt/sandbox/dist",
            "/opt/sandbox/dist/cache",
            STORE,
        ];
        let mut dev = world();
        dev.protected = Protected::new(mounted.iter().copied());
        match route(&dev, |facts| facts.own = &trees) {
            Route::Live(plan) => assert_eq!(plan.kept, ["/opt/sandbox/dist", LINK, STORE]),
            Route::Recreate(why) => panic!("{why}"),
        }
        mounted.push("/opt/sandbox/theirs");
        dev.protected = Protected::new(mounted.iter().copied());
        refused(
            route(&dev, |facts| facts.own = &trees),
            "/opt/sandbox is mounted",
        );
        // A tree that is the whole root has nothing around it to replace.
        dev.protected = Protected::new(["/opt/sandbox"]);
        let whole = [tree("/opt/sandbox", "/opt/sandbox")];
        refused(
            route(&dev, |facts| facts.own = &whole),
            "/opt/sandbox is mounted",
        );
    }

    #[test]
    fn roots_are_the_union_with_nothing_under_another() {
        assert_eq!(
            roots(
                &strings(&["/opt/sandbox/", "/opt/sandbox/netd", "/etc/gitattributes"]),
                &strings(&["/opt/sandbox", "/opt/new-tree", "relative"])
            ),
            strings(&["/etc/gitattributes", "/opt/new-tree", "/opt/sandbox"])
        );
    }

    #[test]
    fn a_run_lines_env_mounts_and_labels_are_read_as_docker_reads_them() {
        let argv = strings(&[
            "run",
            "-e",
            "A=1",
            "--env",
            "B=x=y",
            "--env=C=3",
            "-e",
            "A=2",
            "-v",
            "vol:/work",
            "-v",
            "C:\\Users\\me\\key:/run/secrets/k:ro",
            "--volume=/host:/data/",
            "--label",
            "k=v",
            "--label=flag",
        ]);
        assert_eq!(
            run_env(&argv),
            BTreeMap::from([
                ("A".to_string(), "2".to_string()),
                ("B".to_string(), "x=y".to_string()),
                ("C".to_string(), "3".to_string()),
            ])
        );
        assert_eq!(
            run_mounts(&argv),
            strings(&["/work", "/run/secrets/k", "/data"])
        );
        assert_eq!(
            run_labels(&argv),
            BTreeMap::from([
                ("flag".to_string(), String::new()),
                ("k".to_string(), "v".to_string())
            ])
        );
    }

    fn in_order(script: &str, steps: &[&str]) {
        let mut from = 0;
        for step in steps {
            let at = script[from..]
                .find(step)
                .unwrap_or_else(|| panic!("{step} not after {from} in\n{script}"));
            from += at + step.len();
        }
    }

    #[test]
    fn a_root_with_the_checkouts_trees_in_it_is_replaced_around_them() {
        let script = switch_script(
            "/s",
            &strings(&["/opt/sandbox", "/opt/sandbox-2"]),
            &strings(&[
                "/opt/sandbox/dist",
                "/opt/sandbox/lib/a*b/dist",
                "/opt/sandbox/netd",
            ]),
            "{}",
            None,
        );
        in_order(&script, &[
            "kill -STOP",
            "@intentic-update placing /opt/sandbox'",
            "find '/opt/sandbox' -mindepth 1 -maxdepth 1 ! -name 'lib' ! -name 'dist' ! -name 'netd' -exec rm -rf --one-file-system -- {} +",
            r"find '/opt/sandbox/lib' -mindepth 1 -maxdepth 1 ! -name 'a\*b' -exec",
            "find '/opt/sandbox/lib/a*b' -mindepth 1 -maxdepth 1 ! -name 'dist' -exec",
            "rm -rf --one-file-system -- '/s/opt/sandbox/dist'",
            "rm -rf --one-file-system -- '/s/opt/sandbox/lib/a*b/dist'",
            "rm -rf --one-file-system -- '/s/opt/sandbox/netd'",
            "if [ -d '/s/opt/sandbox' ]; then cp -a -l -- '/s/opt/sandbox'/. '/opt/sandbox'/; fi",
            // A root that only starts with the same words has nothing in it to keep.
            "@intentic-update placing /opt/sandbox-2",
            "rm -rf --one-file-system -- '/opt/sandbox-2'",
        ]);
        assert!(!script.contains("rm -rf --one-file-system -- '/opt/sandbox'\n"));
    }

    #[test]
    fn the_switch_over_marks_first_freezes_the_daemon_replaces_each_root_and_marks_done_last() {
        let script = switch_script(
            "/.intentic-live-update.1",
            &strings(&["/opt/sandbox", "/usr/local/bin/intentic"]),
            &[],
            r#"{"state":"switching"}"#,
            Some(r#"{"state":"done"}"#),
        );
        in_order(&script, &[
            "set -eu",
            r#"printf '%s\n' '{"state":"switching"}' > '/var/lib/intentic/live-update.json.tmp'"#,
            "kill -STOP",
            "@intentic-update placing /opt/sandbox",
            "rm -rf --one-file-system -- '/opt/sandbox'",
            "cp -a -l -- '/.intentic-live-update.1/opt/sandbox' '/opt/sandbox'",
            "mkdir -p -- '/usr/local/bin' && cp -a -l -- '/.intentic-live-update.1/usr/local/bin/intentic' '/usr/local/bin/intentic'",
            "rm -rf --one-file-system -- '/.intentic-live-update.1'",
            r#"printf '%s\n' '{"state":"done"}'"#,
            "mv -f '/var/lib/intentic/live-update.json.tmp' '/var/lib/intentic/live-update.json'",
            "@intentic-update done",
        ]);
        assert!(
            !script.contains("kill -KILL"),
            "the caller restarts the daemon"
        );
        let back = switch_script("/s", &strings(&["/opt/sandbox"]), &[], "{}", None);
        assert!(
            back.contains("rm -f -- '/var/lib/intentic/live-update.json'"),
            "{back}"
        );
    }

    #[test]
    fn the_switch_overs_output_says_which_daemon_it_froze_and_how_far_it_got() {
        let out = "@intentic-update daemon 4242\n@intentic-update placing /opt/sandbox\nnoise\n";
        assert_eq!(frozen_daemon(out), Some(4242));
        assert_eq!(last_mark(out).as_deref(), Some("placing /opt/sandbox"));
        assert_eq!(frozen_daemon("@intentic-update daemon none\n"), None);
    }

    #[test]
    fn the_marker_speaks_only_for_the_update_it_names() {
        assert_eq!(marked(None, 5), Marked::NotBegun);
        assert_eq!(
            marked(Some("{\"at\":4,\"state\":\"done\"}"), 5),
            Marked::NotBegun
        );
        assert_eq!(
            marked(Some("{\"at\":5,\"state\":\"switching\"}"), 5),
            Marked::Switching
        );
        assert!(matches!(
            marked(Some("{\"at\":5,\"state\":\"done\"}"), 5),
            Marked::Done(_)
        ));
        assert_eq!(marked(Some("cut sh"), 5), Marked::NotBegun);
    }
}
