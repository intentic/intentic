use std::collections::HashMap;
use std::time::Duration;

use serde_json::{json, Map, Value};

use crate::docker;
use crate::record::Phase;
use crate::record::{self, ChannelRecord};
use crate::sandbox::loopback;
use crate::sandbox::side::{self, Adoption, Side};
use crate::sandbox::{
    desired, versions, CONTAINER_PREFIX, MOVED_SUFFIX, PARKED_SUFFIX, TUNNEL_PREFIX,
};
use crate::shape::Shape;
use crate::util::{bail, Result};

/* `ic sandbox list --json` — what runs on this machine, what each sandbox should run after its next restart, and what is built and waiting for it: the one answer the machine agent, the desktop app and a person's script all read. */

/// How long a listing waits on docker. A daemon that takes longer than this to list its containers is a machine in
/// trouble, and every caller of this is a screen waiting to draw.
const READ_LIMIT: Duration = Duration::from_secs(20);

/// One `docker ps` row.
#[derive(Debug, PartialEq)]
struct Row {
    name: String,
    state: String,
    image: String,
}

/// Three fields asked for by name. NEVER `{{json .}}`: the whole-object template carries `Size`, so docker walks
/// every container's writable layer to compute it (0.5-1.5s against 60ms), and on Docker Desktop's containerd
/// snapshotter that walk FAILS whenever a temp file vanishes underneath it, which a sandbox writing to /tmp does
/// constantly. A listing broken by a size nothing asked for is every button gated on it, broken.
fn ps_args() -> Vec<String> {
    vec![
        "ps".to_string(),
        "-a".to_string(),
        "--filter".to_string(),
        format!("name=^{CONTAINER_PREFIX}"),
        "--format".to_string(),
        "{{.Names}}\t{{.State}}\t{{.Image}}".to_string(),
    ]
}

fn rows_from(listing: &str) -> Vec<Row> {
    listing
        .lines()
        .filter_map(|line| {
            let mut fields = line.trim_end_matches('\r').split('\t');
            let name = fields.next()?.trim();
            let state = fields.next()?;
            (!name.is_empty()).then(|| Row {
                name: name.to_string(),
                state: state.to_string(),
                image: fields.next().unwrap_or_default().to_string(),
            })
        })
        .collect()
}

/// A workspace container and its tunnel sidecar share the prefix, and a user's own subdomain may legitimately BE
/// `tunnel-something`, so a name is only a sidecar when the workspace container it would belong to exists.
fn is_sidecar(name: &str, rows: &[Row]) -> bool {
    name.strip_prefix(TUNNEL_PREFIX).is_some_and(|slug| {
        rows.iter()
            .any(|row| row.name == format!("{CONTAINER_PREFIX}{slug}"))
    })
}

/// A docker limit field: a positive number is a cap, 0 (docker's "unbounded") and anything unreadable is none.
fn cap_of(value: &Value) -> Option<u64> {
    value.as_u64().filter(|limit| *limit > 0)
}

/// The whitespace-separated tokens of one `NAME=value` in a container's env list.
fn env_tokens(env: &[String], name: &str) -> Vec<String> {
    let prefix = format!("{name}=");
    env.iter()
        .find_map(|entry| entry.strip_prefix(prefix.as_str()))
        .map(|value| value.split_whitespace().map(str::to_string).collect())
        .unwrap_or_default()
}

/// Whether a HostConfig's DeviceRequests carry the GPU, in either spelling docker writes for `--gpus`: the nvidia
/// driver by name, or the `gpu` capability.
fn gpu_requested(host: &Value) -> bool {
    host["DeviceRequests"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|request| {
            request["Driver"] == "nvidia"
                || request["Capabilities"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .any(|set| {
                        set.as_array()
                            .into_iter()
                            .flatten()
                            .any(|cap| *cap == "gpu")
                    })
        })
}

/// One container's share of this machine as docker enforces it (`SandboxResourcesSchema`), from its `docker
/// inspect` object, with the shape it runs with (the owner's ask it carries) and the shape saved for its next
/// restart. `HostConfig` is docker's key, not this repo's vocabulary: under any other name every cap reads absent.
fn resources_from(inspected: &Value, desired: Option<&Shape>) -> Value {
    let host = &inspected["HostConfig"];
    let env: Vec<String> = inspected["Config"]["Env"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|entry| entry.as_str().map(str::to_string))
        .collect();
    let mut resources = Map::new();
    if let Some(memory) = cap_of(&host["Memory"]) {
        resources.insert("memoryBytes".into(), json!(memory));
    }
    if let Some(nanos) = cap_of(&host["NanoCpus"]) {
        resources.insert("cpus".into(), json!(nanos as f64 / 1_000_000_000.0));
    }
    resources.insert("privileged".into(), json!(host["Privileged"] == true));
    resources.insert("gpu".into(), json!(gpu_requested(host)));
    resources.insert(
        "hostRuntime".into(),
        json!(env_tokens(&env, "SANDBOX_RUNTIME")),
    );
    resources.insert(
        "overlayRuntime".into(),
        json!(env_tokens(&env, "SANDBOX_OVERLAY_RUNTIME")),
    );
    resources.insert("shape".into(), Shape::from_env(&env).to_json());
    if let Some(desired) = desired {
        resources.insert("desired".into(), desired.to_json());
    }
    Value::Object(resources)
}

/// The sandbox a container row stands for, and whether the row is a parked container. A parked row beside its live one
/// is the previous version on probation and is not listed; a parked row alone is the sandbox, down, which an interrupted
/// swap left set aside. A copy a move between engines left behind (`<name>.moved`, engine/moves.rs) is no sandbox at all:
/// `ic engine status` and the desktop app's engine card say it, with the day it goes, and nothing may start it (seen on
/// omen, 2026-10-10: listed as a sandbox `<slug>.moved` with a Start button, during the move and for the week after). Pure.
fn row_slug<'a>(row: &'a Row, rows: &[Row]) -> Option<(&'a str, bool)> {
    if row.name.ends_with(MOVED_SUFFIX) {
        return None;
    }
    let name = row.name.strip_prefix(CONTAINER_PREFIX)?;
    match name.strip_suffix(PARKED_SUFFIX) {
        None => Some((name, false)),
        Some(slug)
            if rows
                .iter()
                .any(|other| other.name == format!("{CONTAINER_PREFIX}{slug}")) =>
        {
            None
        }
        Some(slug) => Some((slug, true)),
    }
}

/// What `prepare` built and left waiting for this sandbox, when anything is.
fn staged_of(record: &ChannelRecord) -> Option<Value> {
    let image = record.staged.as_ref()?;
    let mut staged = Map::new();
    staged.insert("image".into(), json!(image));
    if let Some(version) = &record.staged_version {
        staged.insert("version".into(), json!(version));
    }
    if let Some(channel) = &record.staged_channel {
        staged.insert("channel".into(), json!(channel));
    }
    Some(Value::Object(staged))
}

/// What the listing knows of the sandboxes other sides keep: whether each keeper still looks after its own, read once
/// per listing from its heartbeat (side.rs). A slug missing here is read as looked after.
type Leases = HashMap<String, Option<Adoption>>;

/// The other side that keeps a container, off its inspect object. Pure.
fn kept_by(inspected: Option<&Value>, here: &Side) -> Option<Side> {
    inspected
        .and_then(side::created_on_inspected)
        .and_then(|created| side::elsewhere(Some(&created), here))
}

/// The listing, pure over what docker and the records said: one `DeviceSandboxSchema` object per sandbox, in the
/// order docker listed them (newest first). `inspected` is keyed by container name; a container missing from it
/// (it vanished between the two calls, or inspect failed) is listed without `resources` rather than left out.
/// `on_machine` answers whether an image is here, for the rollback targets a rollback can still reach (versions.rs).
fn listing(
    rows: &[Row],
    inspected: &HashMap<String, Value>,
    records: &HashMap<String, ChannelRecord>,
    leases: &Leases,
    on_machine: &dyn Fn(&str) -> bool,
) -> Value {
    let here = side::here();
    let sandboxes: Vec<Value> = rows
        .iter()
        .filter(|row| !is_sidecar(&row.name, rows))
        .filter_map(|row| {
            let (slug, parked) = row_slug(row, rows)?;
            let record = records.get(slug);
            let mut sandbox = Map::new();
            sandbox.insert("slug".into(), json!(slug));
            sandbox.insert("container".into(), json!(row.name));
            let running = row.state == "running" && !parked;
            sandbox.insert("running".into(), json!(running));
            // Put to sleep for idleness and still down: it starts again when somebody opens it (sleep.rs).
            sandbox.insert(
                "asleep".into(),
                json!(!running && record.is_some_and(|record| record.asleep)),
            );
            sandbox.insert("image".into(), json!(row.image));
            if parked {
                sandbox.insert("parked".into(), json!(true));
            }
            if let Some(record) = record {
                if let Some(version) = &record.current_version {
                    sandbox.insert("version".into(), json!(version));
                }
                if let Some(until) = record
                    .swap
                    .as_ref()
                    .filter(|swap| swap.phase == Phase::Probation)
                    .and_then(|swap| swap.until)
                {
                    sandbox.insert("probationUntil".into(), json!(until));
                }
                let targets = versions::targets_json(record, on_machine);
                if targets
                    .as_array()
                    .is_some_and(|targets| !targets.is_empty())
                {
                    sandbox.insert("rollbackTargets".into(), targets);
                }
            }
            // Absent when there is no sidecar at all, which is not the same fact as a sidecar that is down.
            if let Some(tunnel) = rows
                .iter()
                .find(|candidate| candidate.name == format!("{TUNNEL_PREFIX}{slug}"))
            {
                sandbox.insert("tunnelRunning".into(), json!(tunnel.state == "running"));
            }
            // Another side of this computer keeps it (side.rs): its background rounds are that side's to run, while that
            // side looks after it. One that has fallen silent is listed as this side's to run, saying whose it is, so
            // the machine agent's rounds here take it up (the verbs they run adopt it in turn).
            if let Some(side) = kept_by(inspected.get(&row.name), &here) {
                match leases.get(slug) {
                    Some(Some(adoption)) => {
                        sandbox.insert("adoptedFrom".into(), json!(side.wire()));
                        sandbox.insert("keeperSilentSince".into(), json!(adoption.since));
                    }
                    _ => {
                        sandbox.insert("keptElsewhere".into(), json!(side.wire()));
                        sandbox.insert("keptElsewhereName".into(), json!(side.name()));
                    }
                }
            }
            if let Some(inspected) = inspected.get(&row.name) {
                sandbox.insert(
                    "resources".into(),
                    resources_from(inspected, record.and_then(|record| record.desired.as_ref())),
                );
            }
            if let Some(staged) = record.and_then(staged_of) {
                sandbox.insert("staged".into(), staged);
            }
            Some(Value::Object(sandbox))
        })
        .collect();
    Value::Array(sandboxes)
}

/// (2026-12-15) Each row with `lastBackup`, this side's last full backup of it, daily or onto a drive (backup.rs
/// `last_backup`), and `backupBytes`, what ic's own repository of it takes on this machine's disk as last measured
/// (`held_bytes`): what the editor's Backups section and its warnings read. Each null when there is none.
fn with_last_backup(
    listing: Value,
    last: &dyn Fn(&str) -> Value,
    held: &dyn Fn(&str) -> Option<u64>,
) -> Value {
    let Value::Array(rows) = listing else {
        return listing;
    };
    Value::Array(
        rows.into_iter()
            .map(|mut row| {
                if let Some(slug) = row["slug"].as_str().map(str::to_string) {
                    row["lastBackup"] = last(&slug);
                    row["backupBytes"] = json!(held(&slug));
                }
                row
            })
            .collect(),
    )
}

/// (2026-10-27) Each row this side keeps, with its `egress` status (sandbox/egress): what its record holds, the
/// machine's baseline and what ic last did, read without asking the engine. Left off a row another side keeps (its
/// policy is that side's) and one docker would not inspect, as the contract says.
fn with_egress(
    mut listed: Value,
    inspected: &HashMap<String, Value>,
    records: &HashMap<String, ChannelRecord>,
) -> Value {
    let (baseline, _) = crate::sandbox::egress::baseline();
    for row in listed.as_array_mut().into_iter().flatten() {
        if row.get("keptElsewhere").is_some() {
            continue;
        }
        let (Some(slug), Some(container)) = (row["slug"].as_str(), row["container"].as_str())
        else {
            continue;
        };
        let Some(inspected) = inspected.get(container) else {
            continue;
        };
        let status = crate::sandbox::egress::listed(
            slug,
            records.get(slug).and_then(|record| record.egress.as_ref()),
            &baseline,
            inspected,
        );
        if let Some(row) = row.as_object_mut() {
            row.insert("egress".into(), status);
        }
    }
    listed
}

/// (2026-11-05) Each running row's swap bound as the kernel inside it holds it, under `resources`: the container root's
/// (`swapMaxBytes`) and the workload leaf's (`workloadSwapMaxBytes`), bytes or null for unbounded (containment.rs). Read
/// from inside because docker's own account lies on an engine without swap-limit support: it records `MemorySwap: -1`
/// whatever it was asked, and rog's engine drops every bound it is handed. A live reshape's swap, which changes no env
/// var, is the shape's swap too. One short exec per running sandbox, all at once; a row whose sandbox did not answer in
/// time, or that is not running, is listed without the two fields rather than holding the listing.
fn with_swap_bounds(
    mut listed: Value,
    readings: &HashMap<String, crate::sandbox::containment::Reading>,
) -> Value {
    for row in listed.as_array_mut().into_iter().flatten() {
        let Some(reading) = row["container"]
            .as_str()
            .and_then(|name| readings.get(name))
        else {
            continue;
        };
        let Some(resources) = row.get_mut("resources").and_then(Value::as_object_mut) else {
            continue;
        };
        for (field, value) in crate::sandbox::containment::listed_fields(reading) {
            resources.insert(field.into(), value);
        }
        if let (Some(live), Some(shape)) = (
            reading.live,
            resources.get_mut("shape").and_then(Value::as_object_mut),
        ) {
            shape.insert(
                "swapGib".into(),
                live.ask().map_or(Value::Null, |gib| json!(gib)),
            );
            // The caps a live resize put on the container (2026-12-09), which its env does not name.
            for (field, cap) in [("memoryGib", live.memory), ("cpus", live.cpus)] {
                if let Some(cap) = cap {
                    shape.insert(field.into(), cap.map_or(Value::Null, |n| json!(n)));
                }
            }
        }
    }
    listed
}

/// (2026-12-09) Each row's `usage` (usage.rs): the memory its running container holds, as the swap bounds' read saw it,
/// and what its volumes held at the kept measurement `kept`. Left off a row with neither.
fn with_usage(
    mut listed: Value,
    readings: &HashMap<String, crate::sandbox::containment::Reading>,
    kept: Option<&crate::engine::disk_consumers::Breakdown>,
) -> Value {
    for row in listed.as_array_mut().into_iter().flatten() {
        let (Some(slug), Some(container)) = (row["slug"].as_str(), row["container"].as_str())
        else {
            continue;
        };
        let memory = readings.get(container).and_then(|reading| reading.memory);
        if let (Some(usage), Some(row)) = (
            crate::sandbox::usage::usage_json(slug, memory, kept),
            row.as_object_mut(),
        ) {
            row.insert("usage".into(), usage);
        }
    }
    listed
}

/// `docker inspect --format '{{json .}}'` over several containers prints one object per line, each named with a
/// leading slash no other reader uses. A line that is not one object is a warning riding along.
fn inspected_from(listing: &str) -> HashMap<String, Value> {
    listing
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .filter_map(|value| {
            let name = value["Name"].as_str()?.trim_start_matches('/').to_string();
            Some((name, value))
        })
        .collect()
}

/// Every container under the sandbox prefix, as one bounded `docker ps -a` answered.
fn ps_asked() -> Result<docker::Bounded> {
    let args = ps_args();
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    docker::capture_bounded(&arg_refs, READ_LIMIT)
}

/// Its rows; an engine that did not answer, or refused, is a stop rather than an empty list.
fn ps_rows() -> Result<Vec<Row>> {
    rows_of(&ps_asked()?)
}

/// The rows where nobody has asked yet whether docker is there. Rows of ours say it is. Anything else has the gate every
/// flow shares say what is wrong and what to do about it, an empty listing too: a Docker switched to Windows containers
/// lists none of ours, which is not a machine without sandboxes. An engine that let the listing run out of time is not
/// waited for a second time.
fn gated_rows() -> Result<Vec<Row>> {
    let ps = match ps_asked() {
        Ok(ps) => ps,
        Err(err) => {
            docker::require_daemon()?;
            return Err(err);
        }
    };
    if !ps.timed_out && (ps.code != Some(0) || rows_from(&ps.stdout).is_empty()) {
        docker::require_daemon()?;
    }
    rows_of(&ps)
}

fn rows_of(ps: &docker::Bounded) -> Result<Vec<Row>> {
    if ps.timed_out || ps.code != Some(0) {
        bail!(
            "{}",
            crate::ui::explain(
                "The sandboxes on this device could not be listed.",
                Some(&if ps.timed_out {
                    format!("Docker did not answer within {}s.", READ_LIMIT.as_secs())
                } else {
                    format!("Docker refused: {}", ps.stderr.trim())
                }),
                Some("ic docker prepare --dry-run"),
            )
        );
    }
    Ok(rows_from(&ps.stdout))
}

/// One sandbox as the listing names it, without the reads a whole listing makes: for the flows that only need to know
/// what this machine has and what of it runs (`ic os record`, `ic os reboot`, `ic os pair`, `ic sandbox attention`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Seen {
    pub slug: String,
    pub container: String,
    pub running: bool,
}

/// Every sandbox on this machine, by the listing's own rules (a sidecar, a parked container beside its live one and a
/// moved copy are none), with whether each runs. Err when docker could not say, never an empty list in its place.
#[cfg_attr(not(unix), allow(dead_code))] // read by `ic os`, which is unix-only
pub fn seen() -> Result<Vec<Seen>> {
    Ok(seen_from(&ps_rows()?))
}

/// `seen` for a run that has not asked yet whether docker is there.
pub fn seen_gated() -> Result<Vec<Seen>> {
    Ok(seen_from(&gated_rows()?))
}

/// The same, over rows docker already gave. Pure.
fn seen_from(rows: &[Row]) -> Vec<Seen> {
    rows.iter()
        .filter(|row| !is_sidecar(&row.name, rows))
        .filter_map(|row| {
            let (slug, parked) = row_slug(row, rows)?;
            Some(Seen {
                slug: slug.to_string(),
                container: row.name.clone(),
                running: row.state == "running" && !parked,
            })
        })
        .collect()
}

/// One bounded `docker inspect` over every row, keyed by container name. A container that vanished between the two
/// calls fails the command with the others still on stdout, so what came back is kept.
fn inspect_all(rows: &[Row]) -> HashMap<String, Value> {
    if rows.is_empty() {
        return HashMap::new();
    }
    let mut inspect = vec!["inspect", "--format", "{{json .}}"];
    inspect.extend(rows.iter().map(|row| row.name.as_str()));
    docker::capture_bounded(&inspect, READ_LIMIT)
        .map(|ran| inspected_from(&ran.stdout))
        .unwrap_or_default()
}

/// Every sandbox on this machine with its inspect object (None when docker would not inspect it): for the flows that
/// dial each one over its loopback port (`ic sandbox attention`).
pub fn seen_inspected() -> Result<Vec<(Seen, Option<Value>)>> {
    let rows = ps_rows()?;
    let mut inspected = inspect_all(&rows);
    Ok(seen_from(&rows)
        .into_iter()
        .map(|seen| {
            let found = inspected.remove(&seen.container);
            (seen, found)
        })
        .collect())
}

/// `ic sandbox list --json`: one line of JSON on stdout, and nothing else there.
pub fn list_json() -> Result<()> {
    let rows = gated_rows()?;
    let inspected = inspect_all(&rows);
    let here = side::here();
    let mut records = HashMap::new();
    let mut leases: Leases = HashMap::new();
    for row in rows.iter().filter(|row| !is_sidecar(&row.name, &rows)) {
        let Some((slug, _parked)) = row_slug(row, &rows) else {
            continue;
        };
        let theirs = kept_by(inspected.get(&row.name), &here);
        if let Some(keeper) = &theirs {
            leases.insert(slug.to_string(), side::lease(slug, keeper));
        }
        // A share an older ic saved becomes the record's desired shape here as anywhere; a record that cannot be
        // read lists the sandbox without what is waiting for it rather than failing the whole listing.
        if let Err(err) = desired::adopt_legacy(slug, &row.name) {
            crate::ui::warn(&err.0);
        }
        // The inspect above carries the env already: keeping the report key costs a file write only when it changed.
        if let Some(env) = inspected
            .get(&row.name)
            .and_then(|value| value["Config"]["Env"].as_array())
        {
            let value = |name: &str| {
                env.iter()
                    .filter_map(Value::as_str)
                    .find_map(|pair| pair.strip_prefix(&format!("{name}=")))
            };
            // Never a record made here for another side's sandbox: that side's home keeps it (record.rs).
            crate::sandbox::fix::report::remember_unless_elsewhere(
                slug,
                value("CONNECT_TOKEN"),
                value("PLATFORM_URL"),
                theirs.as_ref(),
            );
        }
        if let Ok(record) = record::read(slug) {
            records.insert(slug.to_string(), record);
        }
    }
    let listed = listing(&rows, &inspected, &records, &leases, &|image| {
        docker::image_exists(image)
    });
    // How this machine reaches each one with no network (loopback.rs): its id, its loopback port, the platform's id,
    // and the owner's name and logo the daemon kept.
    let containers: Vec<String> = listed
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|row| row["container"].as_str().map(str::to_string))
        .collect();
    let listed = with_egress(listed, &inspected, &records);
    let listed = with_last_backup(
        listed,
        &crate::sandbox::backup::last_backup,
        &crate::sandbox::backup::held_bytes,
    );
    let running: Vec<String> = listed
        .as_array()
        .into_iter()
        .flatten()
        .filter(|row| row["running"] == true)
        .filter_map(|row| row["container"].as_str().map(str::to_string))
        .collect();
    let readings: HashMap<String, crate::sandbox::containment::Reading> =
        crate::sandbox::containment::read_all(&running)
            .into_iter()
            .collect();
    let listed = with_swap_bounds(listed, &readings);
    // (2026-12-09) What each one uses (usage.rs): the memory the same reads saw, and its volumes at the last measurement,
    // a new one started in the background when that is old and a sandbox here is this side's own.
    let keeps_any = listed
        .as_array()
        .into_iter()
        .flatten()
        .any(|row| row.get("keptElsewhere").is_none());
    let kept = crate::sandbox::usage::kept_for_listing(keeps_any);
    let listed = with_usage(listed, &readings, kept.as_ref());
    // The reads above brought the facts of each sandbox that answered.
    let mut facts: HashMap<String, loopback::VolumeFacts> = readings
        .into_iter()
        .filter_map(|(container, reading)| Some((container, reading.facts?)))
        .collect();
    let silent: Vec<String> = containers
        .into_iter()
        .filter(|container| !facts.contains_key(container))
        .collect();
    facts.extend(loopback::volume_facts(&silent, &inspected));
    // allow(terminal-output): the --json answer, one line of JSON the desktop app and the machine agent read.
    println!("{}", loopback::with_addressing(listed, &inspected, &facts));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rows() -> Vec<Row> {
        rows_from(
            "intentic-sandbox-work\trunning\tghcr.io/intentic/sandbox:stable\n\
             intentic-sandbox-tunnel-work\texited\tcloudflare/cloudflared\n\
             intentic-sandbox-tunnel-lab\tcreated\tintentic-sandbox-env-lab:abc\n",
        )
    }

    #[test]
    fn a_listing_asks_for_the_version_of_docker_only_where_it_shows_no_sandbox() {
        let world = crate::world::World::new();
        let docker = &world.docker;
        let versions = || docker.ran_with("version").len();
        docker.said("version", "linux\n");
        docker.said("ps -a", "intentic-sandbox-work\trunning\timg:1\n");
        assert_eq!(seen_gated().unwrap().len(), 1);
        assert_eq!(versions(), 0);
        docker.said("ps -a", "");
        assert!(seen_gated().unwrap().is_empty());
        assert!(versions() > 0);
        let before = versions();
        docker.refused("ps -a", "permission denied");
        assert!(seen_gated().unwrap_err().0.contains("could not be listed"));
        assert!(versions() > before);
    }

    #[test]
    fn the_swap_bound_in_force_is_listed_as_read_inside_and_a_live_swap_is_the_shapes() {
        use crate::sandbox::containment::{parse_reading, Reading};
        let listed = json!([
            { "container": "intentic-sandbox-a", "running": true, "resources": { "shape": { "swapGib": null } } },
            { "container": "intentic-sandbox-b", "running": true, "resources": { "shape": { "swapGib": 2 } } },
            { "container": "intentic-sandbox-c", "running": false, "resources": { "shape": { "swapGib": null } } },
            { "container": "intentic-sandbox-d", "running": true, "resources": { "shape": { "swapGib": 2 } } },
        ]);
        let mut readings: HashMap<String, Reading> = HashMap::new();
        readings.insert(
            "intentic-sandbox-a".into(),
            parse_reading("root=max\nworkload=4294967296\noverride={\"swapGib\":4}\n"),
        );
        readings.insert(
            "intentic-sandbox-b".into(),
            parse_reading("root=max\nworkload=\noverride=\n"),
        );
        readings.insert(
            "intentic-sandbox-d".into(),
            parse_reading(
                "root=max\nworkload=4294967296\noverride={\"default\":true,\"swapGib\":4}\n",
            ),
        );
        let out = with_swap_bounds(listed, &readings);
        assert_eq!(out[0]["resources"]["swapMaxBytes"], Value::Null);
        assert_eq!(
            out[0]["resources"]["workloadSwapMaxBytes"],
            json!(4294967296u64)
        );
        assert_eq!(out[0]["resources"]["shape"]["swapGib"], json!(4));
        // An image without a workload leaf lists the root alone, and keeps the swap its env names.
        assert!(out[1]["resources"].get("workloadSwapMaxBytes").is_none());
        assert_eq!(out[1]["resources"]["shape"]["swapGib"], json!(2));
        // Nothing read, nothing claimed.
        assert!(out[2]["resources"].get("swapMaxBytes").is_none());
        // Set back to the default live: listed as the default, over the number its env still names.
        assert_eq!(out[3]["resources"]["shape"]["swapGib"], Value::Null);
        // Resized live (2026-12-09): the caps the override names win over the env's, one it does not name stays.
        let listed = json!([{ "container": "intentic-sandbox-e", "running": true,
            "resources": { "shape": { "memoryGib": 12, "cpus": 4, "swapGib": null } } }]);
        readings.insert(
            "intentic-sandbox-e".into(),
            parse_reading("root=max\nworkload=4294967296\noverride={\"swapGib\":4,\"default\":true,\"memoryGib\":16,\"cpus\":null}\n"),
        );
        let out = with_swap_bounds(listed, &readings);
        assert_eq!(
            out[0]["resources"]["shape"],
            json!({ "memoryGib": 16, "cpus": null, "swapGib": null })
        );
    }

    #[test]
    fn a_copy_a_move_between_engines_left_behind_is_never_listed() {
        // During a move (the sandbox's container renamed, nothing yet on the other engine) and after it.
        for listing_text in [
            "intentic-sandbox-work.moved\texited\timg:1\n",
            "intentic-sandbox-work\trunning\timg:1\nintentic-sandbox-work.moved\texited\timg:1\n",
        ] {
            let listed = listing(
                &rows_from(listing_text),
                &HashMap::new(),
                &HashMap::new(),
                &HashMap::new(),
                &|_| true,
            );
            let slugs: Vec<&str> = listed
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|sandbox| sandbox["slug"].as_str())
                .collect();
            assert!(
                slugs.iter().all(|slug| !slug.ends_with(".moved")),
                "{slugs:?}"
            );
        }
    }

    #[test]
    fn a_parked_container_is_listed_as_its_sandbox_only_when_it_stands_alone() {
        let probation = rows_from(
            "intentic-sandbox-work\trunning\timg:new\nintentic-sandbox-work.previous\texited\timg:old\n",
        );
        let listed = listing(
            &probation,
            &HashMap::new(),
            &HashMap::new(),
            &HashMap::new(),
            &|_| true,
        );
        assert_eq!(listed.as_array().map(Vec::len), Some(1));
        assert_eq!(listed[0]["slug"], "work");
        assert!(listed[0].get("parked").is_none());

        let interrupted = rows_from("intentic-sandbox-work.previous\texited\timg:old\n");
        let listed = listing(
            &interrupted,
            &HashMap::new(),
            &HashMap::new(),
            &HashMap::new(),
            &|_| true,
        );
        assert_eq!(listed[0]["slug"], "work");
        assert_eq!(listed[0]["parked"], true);
        assert_eq!(listed[0]["running"], false);
    }

    #[test]
    fn every_row_says_its_last_backup_or_null() {
        let listed = json!([{ "slug": "a" }, { "slug": "b" }]);
        let rows = with_last_backup(
            listed,
            &|slug| {
                if slug == "a" {
                    json!({ "at": 1, "repo": "/r", "snapshot": "s" })
                } else {
                    Value::Null
                }
            },
            &|slug| (slug == "a").then_some(7),
        );
        assert_eq!(rows[0]["lastBackup"]["snapshot"], "s");
        assert_eq!(rows[0]["backupBytes"], 7);
        assert_eq!(rows[1]["lastBackup"], Value::Null);
        assert_eq!(rows[1]["backupBytes"], Value::Null);
    }

    #[test]
    fn a_sandbox_put_to_sleep_is_listed_asleep_until_it_runs_again() {
        let rows = rows_from("intentic-sandbox-nap\texited\timg:1\nintentic-sandbox-woke\trunning\timg:1\nintentic-sandbox-off\texited\timg:1\n");
        let asleep = ChannelRecord {
            asleep: true,
            ..ChannelRecord::default()
        };
        let records = HashMap::from([
            ("nap".to_string(), asleep.clone()),
            // Started from Docker Desktop before any fix run cleared the record: awake.
            ("woke".to_string(), asleep),
            (
                "off".to_string(),
                ChannelRecord {
                    held: true,
                    ..ChannelRecord::default()
                },
            ),
        ]);
        let listed = listing(&rows, &HashMap::new(), &records, &HashMap::new(), &|_| true);
        let asleep_of = |slug: &str| {
            listed
                .as_array()
                .and_then(|all| all.iter().find(|row| row["slug"] == slug))
                .map(|row| row["asleep"].clone())
        };
        assert_eq!(asleep_of("nap"), Some(json!(true)));
        assert_eq!(asleep_of("woke"), Some(json!(false)));
        assert_eq!(asleep_of("off"), Some(json!(false)), "held is not asleep");
    }

    #[test]
    fn a_sidecar_is_a_tunnel_whose_sandbox_exists_and_a_tunnel_named_sandbox_is_a_sandbox() {
        let rows = rows();
        assert_eq!(rows.len(), 3);
        assert!(is_sidecar("intentic-sandbox-tunnel-work", &rows));
        // A user's own subdomain may be `tunnel-lab`: no `intentic-sandbox-lab` exists, so it is a sandbox.
        assert!(!is_sidecar("intentic-sandbox-tunnel-lab", &rows));
    }

    #[test]
    fn the_listing_carries_running_desired_and_staged_state_in_the_contracts_shape() {
        let rows = rows();
        let inspected = inspected_from(
            &json!({
                "Name": "/intentic-sandbox-work",
                "HostConfig": {
                    "Memory": 12u64 * 1024 * 1024 * 1024,
                    "NanoCpus": 4_000_000_000u64,
                    "Privileged": false,
                    "DeviceRequests": [{ "Driver": "", "Capabilities": [["gpu"]] }],
                },
                "Config": { "Env": ["SANDBOX_MEMORY=12g", "SANDBOX_RUNTIME=--gpus=all", "SANDBOX_OVERLAY_RUNTIME=--device=/dev/net/tun"] },
            })
            .to_string(),
        );
        let records = HashMap::from([(
            "work".to_string(),
            ChannelRecord {
                staged: Some("img:next".to_string()),
                staged_version: Some("1.4.2".to_string()),
                desired: Some(Shape {
                    memory: Some("20g".to_string()),
                    cpus: None,
                    privileged: false,
                    gpus: true,
                    swap: Some("2g".to_string()),
                }),
                ..ChannelRecord::default()
            },
        )]);
        assert_eq!(
            listing(&rows, &inspected, &records, &HashMap::new(), &|_| true),
            json!([
                {
                    "slug": "work",
                    "container": "intentic-sandbox-work",
                    "running": true,
                    "asleep": false,
                    "image": "ghcr.io/intentic/sandbox:stable",
                    "tunnelRunning": false,
                    "resources": {
                        "memoryBytes": 12u64 * 1024 * 1024 * 1024,
                        "cpus": 4.0,
                        "privileged": false,
                        "gpu": true,
                        "hostRuntime": ["--gpus=all"],
                        "overlayRuntime": ["--device=/dev/net/tun"],
                        "shape": { "memoryGib": 12, "cpus": null, "privileged": false, "gpu": true, "swapGib": null },
                        "desired": { "memoryGib": 20, "cpus": null, "privileged": false, "gpu": true, "swapGib": 2 },
                    },
                    "staged": { "image": "img:next", "version": "1.4.2" },
                },
                // Not inspected (it vanished, or the inspect failed): listed, with nothing said about its share.
                {
                    "slug": "tunnel-lab",
                    "container": "intentic-sandbox-tunnel-lab",
                    "running": false,
                    "asleep": false,
                    "image": "intentic-sandbox-env-lab:abc",
                },
            ])
        );
    }

    #[test]
    fn a_sandbox_the_other_side_of_this_computer_created_is_marked_as_kept_there() {
        let rows = rows_from("intentic-sandbox-mine\trunning\timg:1\nintentic-sandbox-theirs\trunning\timg:1\nintentic-sandbox-old\trunning\timg:1\nintentic-sandbox-silent\trunning\timg:1\n");
        let here = side::here();
        let other = if here.platform == "windows" {
            "linux"
        } else {
            "windows"
        };
        let inspected: HashMap<String, Value> = [
            ("intentic-sandbox-mine", json!({ "Config": { "Env": [format!("HOST_PLATFORM={}", here.platform)] } })),
            ("intentic-sandbox-theirs", json!({ "Config": { "Env": [format!("HOST_PLATFORM={other}")] } })),
            ("intentic-sandbox-old", json!({ "Config": { "Env": ["PATH=/bin"] } })),
            ("intentic-sandbox-silent", json!({ "Config": { "Env": [format!("HOST_PLATFORM={other}"), "HOST_ENV=gone".to_string()] } })),
        ]
        .into_iter()
        .map(|(name, value)| (name.to_string(), value))
        .collect();
        let leases: Leases = HashMap::from([(
            "silent".to_string(),
            Some(Adoption {
                from: Side::new(other, Some("gone")),
                since: Some(5),
            }),
        )]);
        let listed = listing(&rows, &inspected, &HashMap::new(), &leases, &|_| true);
        let row = |slug: &str| {
            listed
                .as_array()
                .and_then(|all| all.iter().find(|row| row["slug"] == slug))
                .cloned()
                .unwrap_or_default()
        };
        assert_eq!(row("mine").get("keptElsewhere"), None);
        assert_eq!(row("theirs")["keptElsewhere"], json!(other));
        assert_eq!(
            row("old").get("keptElsewhere"),
            None,
            "a container from before HOST_PLATFORM is everyone's"
        );
        // A keeper gone silent: listed as this side's to run, naming whose it is.
        assert_eq!(row("silent").get("keptElsewhere"), None);
        assert_eq!(row("silent")["adoptedFrom"], json!(format!("{other}/gone")));
        assert_eq!(row("silent")["keeperSilentSince"], json!(5));
    }

    #[test]
    fn unbounded_caps_are_absent_and_the_nvidia_driver_is_a_gpu_too() {
        let resources = resources_from(
            &json!({
                "HostConfig": { "Memory": 0, "NanoCpus": 0, "Privileged": true, "DeviceRequests": [{ "Driver": "nvidia" }] },
                "Config": { "Env": [] },
            }),
            None,
        );
        assert_eq!(
            resources,
            json!({
                "privileged": true,
                "gpu": true,
                "hostRuntime": [],
                "overlayRuntime": [],
                "shape": { "memoryGib": null, "cpus": null, "privileged": false, "gpu": false, "swapGib": null },
            })
        );
    }

    /* The key is DOCKER's (`HostConfig`), not this repo's vocabulary. A sweep once renamed it in a reader and in its fixtures together, and every cap read absent while the suite kept passing; a reader aimed at any other key sees an unbounded, unprivileged container. */
    #[test]
    fn the_share_is_read_under_dockers_own_key_so_a_renamed_one_cannot_pass() {
        let as_docker_emits_it = json!({
            "Name": "/intentic-sandbox-work",
            "HostConfig": { "Memory": 17_179_869_184u64, "NanoCpus": 0, "Privileged": true, "DeviceRequests": null },
            "Config": { "Env": ["SANDBOX_RUNTIME=--privileged"] },
        });
        let resources = resources_from(&as_docker_emits_it, None);
        assert_eq!(resources["memoryBytes"], json!(17_179_869_184u64));
        assert_eq!(resources["privileged"], json!(true));
        let renamed = json!({
            "DeviceConfig": as_docker_emits_it["HostConfig"].clone(),
            "Config": as_docker_emits_it["Config"].clone(),
        });
        assert_eq!(resources_from(&renamed, None)["privileged"], json!(false));
        assert!(resources_from(&renamed, None).get("memoryBytes").is_none());
    }

    #[test]
    fn a_line_that_is_not_one_inspect_object_is_skipped() {
        let inspected = inspected_from("WARNING: something\n{\"Name\":\"/intentic-sandbox-a\"}\n");
        assert_eq!(
            inspected.keys().collect::<Vec<_>>(),
            vec!["intentic-sandbox-a"]
        );
    }

    #[test]
    fn what_runs_is_named_by_the_listings_own_rules() {
        let rows = rows_from(
            "intentic-sandbox-work\trunning\timg:new\n\
             intentic-sandbox-work.previous\texited\timg:old\n\
             intentic-sandbox-tunnel-work\trunning\tcloudflare/cloudflared\n\
             intentic-sandbox-lab\texited\timg:1\n\
             intentic-sandbox-gone.previous\trunning\timg:1\n\
             intentic-sandbox-old.moved\texited\timg:1\n",
        );
        let seen = seen_from(&rows);
        let named: Vec<(&str, bool)> = seen
            .iter()
            .map(|seen| (seen.slug.as_str(), seen.running))
            .collect();
        // The sidecar, the parked container beside its live one and the moved copy are no sandbox; a parked container
        // alone is its sandbox, down, whatever docker says of its state.
        assert_eq!(named, vec![("work", true), ("lab", false), ("gone", false)]);
        assert_eq!(seen[0].container, "intentic-sandbox-work");
    }
}
