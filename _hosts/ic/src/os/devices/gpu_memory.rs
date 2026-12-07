use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::Write as _;
use std::os::unix::fs::OpenOptionsExt as _;
use std::path::PathBuf;

use serde_json::{json, Value};

use super::super::Paths;
use crate::sandbox::listing;

/* THE SCREEN'S SHARE OF GRAPHICS MEMORY (2026-12-07, desktop edition). A sandbox the owner lets draw gets the machine's
render nodes (policy.rs `screen_line`), and with them the power to fill the graphics card's memory: a game or a WebGL
page that asks for all of it pushes the desktop's own buffers (sway's, the Intentic app's) out to system memory, and the
bar and the shell stutter or stall while the sandbox draws. The kernel's device memory controller (cgroup v2 `dmem`)
accounts each region a driver registers (`drm/0000:03:00.0/vram`) per cgroup, and the controller service keeps two
settings in it, as root, since Docker has no flag for either and `ic os screen serve` runs as the intentic user:

- THE SCREEN'S RESERVE: `dmem.low` on user.slice, for each region an eighth of it, at least 512 MiB and at most 1 GiB,
  and never more than half ([`reserve`]). user.slice rather than the intentic user's user@1990.service: greetd starts
  the session through PAM, so sway, the Intentic app and mako run in logind's session scope
  (user-1990.slice/session-N.scope) beside user@1990.service, not in it, and the scope's name changes with each login.
  user.slice holds both and nothing a sandbox runs (containers are under system.slice), it lives as long as the machine
  is up, and as a child of the root its own `low` is its protection, with no ancestor to grant it too. The controller is
  not enabled below it, so every process in it is charged to it. The figure is arithmetic, not a measurement: a 4K
  output's swapchain is up to four 33 MB buffers, the app's window two or three more, the wallpaper one, so one 4K
  screen holds about 300 MB and two about 550 MB before any texture; 512 MiB covers one 4K or two 1440p screens, an
  eighth of a large card up to 1 GiB covers two 4K screens, and half at most leaves a sandbox half of an APU's small
  carve-out.
- A CAP PER SANDBOX THAT DRAWS: `dmem.max` on its container's own cgroup (`system.slice/docker-<id>.scope`), each region
  less the screen's reserve ([`cap`]), so no one sandbox can hold the whole card. A sandbox that hits it evicts only its
  own buffers. "Draws" is what its container was given, not today's grants: a render node (or `/dev/dri` whole) on its
  line, or privileged (which sees every device and could lift the cap again: there it guards against an honest app, not
  a hostile one). A microVM reaches no GPU. A sandbox's cgroup namespace keeps it from raising its own cap: systemd
  mounts cgroup2 with nsdelegate, which refuses a write to the namespace root's limits from inside.

What the kernel does with these (Fedora 44 runs 7.3; kernel/cgroup/dmem.c, drivers/gpu/drm/ttm/ttm_bo.c, as of
2026-12-07): `dmem.max` holds in every case, since a charge over it fails and eviction is then limited to the cgroup
that hit it. `dmem.low` holds one way only. The screen's allocations made while it is under its reserve may evict
unprotected buffers rather than spill to system memory (TTM's "below protection" path computes protection from the root,
where user.slice's own low counts). But when a sandbox that is under its cap allocates into a full card, TTM measures
protection from the closest cgroup the two share, which for user.slice and system.slice is the root, and
`dmem_cgroup_state_evict_valuable` lets anything be evicted when that cgroup is the root (dmem.min alike). So with one
sandbox drawing the cap alone keeps the reserve free of it; two sandboxes drawing at once can still crowd the screen
until it allocates again and takes its share back.

Only what is not already so is written ([`plan`]): `+dmem` in cgroup.subtree_control of the root and system.slice (and
of any other cgroup on the way to a target, as Docker's cgroupfs driver's /docker), then one region per write (7.3 takes
exactly one, "cgroup/dmem: accept only one region per limit write"), each opened O_NONBLOCK so lowering a cap over what
a sandbox already holds throttles it without the service waiting on the driver's reclaim. systemd knows only cpu,
cpuset, io, memory and pids: it writes `+name`/`-name` for those five alone (src/shared/cgroup-setup.c `cg_enable` in
v259), so it never takes dmem back out of a subtree_control. A container's cgroup is made afresh at every start, with no
limit, so the service looks again each time Docker starts one (one `docker events` child), and at its own start and
Docker's.

Which drivers register a region in 7.3: amdgpu (`vram`, an APU's carve-out included), xe (`vram0`, `vram1`: discrete Arc
only, as integrated Xe has no VRAM) and nouveau (`vram`, Tesla and later). i915, virtio-gpu, vmwgfx, qxl and NVIDIA's
own driver register none; a machine with no region (or a kernel without the controller) does nothing and says why once.
What the service did is in /run/intentic-os/gpu-memory.json, which `ic os screen status` reads beside the live
counters. */

/// Where cgroup v2 is mounted.
const CGROUPS: &str = "/sys/fs/cgroup";
/// The cgroup the screen's reserve is kept on: the screen's session and the intentic user's services are under it, and
/// nothing a sandbox runs.
const SESSION: &str = "/user.slice";
/// The cgroup Docker's systemd driver puts every container under: the controller is enabled in it whether or not a
/// sandbox draws now.
const CONTAINERS: &str = "/system.slice";
/// The controller's name in cgroup.controllers and cgroup.subtree_control.
const CONTROLLER: &str = "dmem";

const MIB: u64 = 1 << 20;
/// The least the screen keeps of a region, unless that is more than half of it.
const RESERVE_LEAST: u64 = 512 * MIB;
/// The most it keeps.
const RESERVE_MOST: u64 = 1024 * MIB;

/// The kernel has no device memory controller (the contract's golden says it too).
pub const NO_CONTROLLER: &str = "This computer's kernel has no device memory controller (cgroup dmem), so the screen keeps no graphics memory of its own and a sandbox that draws can take all of it.";
/// No driver registers a region (the contract's golden says it too).
pub const NO_REGION: &str = "No graphics card here reports its memory to the kernel's device memory controller (amdgpu, xe and nouveau do; i915 and NVIDIA's own driver do not), so a sandbox that draws can take the graphics memory the screen needs.";
/// The controller service is not running, or has not looked yet.
pub const NOT_SERVING: &str = "The device service that keeps the screen's graphics memory (intentic-input.service) is not running.";

/// The service's record of what it kept, for `ic os screen status`.
fn record_file(paths: &Paths) -> PathBuf {
    paths.at("/run/intentic-os/gpu-memory.json")
}

/// A file of the cgroup tree, as [`plan`] names it (`/system.slice/cgroup.subtree_control`), on disk.
fn on_disk(paths: &Paths, file: &str) -> PathBuf {
    paths.at(CGROUPS).join(file.trim_start_matches('/'))
}

/// A cgroup's file by name, the root's at `/name`. Pure.
fn file_in(cgroup: &str, name: &str) -> String {
    format!("{}/{name}", cgroup.trim_end_matches('/'))
}

/// One region of device memory the controller accounts: its name and its size in bytes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Region {
    pub name: String,
    pub capacity: u64,
}

/// The graphics regions in the root's `dmem.capacity` (`drm/0000:03:00.0/vram 8573157376` a line); anything that is
/// not a DRM device's, or does not read, is left out. Pure.
pub fn regions(capacity: &str) -> Vec<Region> {
    capacity
        .lines()
        .filter_map(|line| {
            let (name, bytes) = line.trim().split_once(char::is_whitespace)?;
            let capacity = bytes.trim().parse::<u64>().ok()?;
            (name.starts_with("drm/") && !name[4..].is_empty()).then(|| Region {
                name: name.to_string(),
                capacity,
            })
        })
        .collect()
}

/// A nested-keyed dmem file (`dmem.current`, `dmem.low`, `dmem.max`): each region's bytes, None where it says `max`.
/// Pure.
pub fn values(text: &str) -> BTreeMap<String, Option<u64>> {
    text.lines()
        .filter_map(|line| {
            let (name, value) = line.trim().split_once(char::is_whitespace)?;
            let value = match value.trim() {
                "max" => None,
                bytes => Some(bytes.parse::<u64>().ok()?),
            };
            Some((name.to_string(), value))
        })
        .collect()
}

/// What the screen keeps of a region of `capacity` bytes: an eighth, at least 512 MiB and at most 1 GiB, and never more
/// than half of it. Pure.
pub fn reserve(capacity: u64) -> u64 {
    (capacity / 8)
        .clamp(RESERVE_LEAST, RESERVE_MOST)
        .min(capacity / 2)
}

/// The most of a region a sandbox that draws may hold: all of it but the screen's reserve. Pure.
pub fn cap(capacity: u64) -> u64 {
    capacity - reserve(capacity)
}

/// Why the screen keeps no graphics memory on this machine, or None where it can: the root's cgroup.controllers must
/// name the controller, and some driver must have registered a region. Pure.
pub fn blocker(controllers: Option<&str>, regions: &[Region]) -> Option<&'static str> {
    if !controllers.is_some_and(|names| names.split_whitespace().any(|name| name == CONTROLLER)) {
        return Some(NO_CONTROLLER);
    }
    if regions.is_empty() {
        return Some(NO_REGION);
    }
    None
}

/// Whether a container, by its `docker inspect`, can draw with the machine's GPU now: it runs, outside a microVM, and its
/// line gave it a DRM device (the render nodes policy.rs hands a sandbox let draw, or `/dev/dri` whole), or it is
/// privileged and sees every device. Read from the container rather than the grants: one let draw since keeps no GPU
/// until its recreate, and one no longer let draw keeps its render node until then. Pure.
pub fn draws(inspect: &Value) -> bool {
    let host = &inspect["HostConfig"];
    let running = inspect["State"]["Pid"].as_u64().is_some_and(|pid| pid > 0);
    let runtime = host["Runtime"].as_str().unwrap_or("runc");
    let gpu = host["Devices"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|device| device["PathOnHost"].as_str())
        .any(|path| path == "/dev/dri" || path.starts_with("/dev/dri/"));
    running && super::super::screen::shares_sockets(runtime) && (gpu || host["Privileged"] == true)
}

/// A container's own cgroup, from its init's (as /proc/<pid>/cgroup names it, which may be a cgroup the sandbox made
/// below its own): the shortest prefix whose last part is `docker-<id>.scope` (systemd's cgroup driver) or `<id>`
/// (cgroupfs's), so a cgroup the sandbox names after itself further down is never taken for it. None when there is no
/// such part, or the path is not a plain absolute one. Pure.
pub fn container_cgroup(init: &str, id: &str) -> Option<String> {
    if !init.starts_with('/') || id.len() < 12 || !id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    let scope = format!("docker-{id}.scope");
    let mut cgroup = String::new();
    for part in init.split('/').skip(1) {
        if part.is_empty() || part == "." || part == ".." {
            return None;
        }
        cgroup.push('/');
        cgroup.push_str(part);
        if part == scope || part == id {
            return Some(cgroup);
        }
    }
    None
}

/// The cgroups whose subtree_control must name the controller for `cgroup` to have dmem files of its own: the root, then
/// each one down to its parent. Pure.
fn ancestors(cgroup: &str) -> Vec<String> {
    let parts: Vec<&str> = cgroup.split('/').filter(|part| !part.is_empty()).collect();
    (0..parts.len())
        .map(|depth| format!("/{}", parts[..depth].join("/")))
        .collect()
}

/// One write into the cgroup tree: a file (from the mount, `/user.slice/dmem.low`) and the line written to it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Write {
    pub file: String,
    pub line: String,
}

/// What to write for the screen's reserve on user.slice and a cap on each of `drawing` (cgroups), as the tree stands
/// (`read` answers a file under the mount, None where there is none): `+dmem` in each subtree_control on the way that
/// lacks it (the root's and system.slice's, then any other on a target's way), then each region's value where it is not
/// already that, the reserve before the caps. A cgroup that is not there (`cgroup.controllers` unread) gets nothing.
/// Pure but for `read`.
pub fn plan(
    regions: &[Region],
    drawing: &[String],
    read: impl Fn(&str) -> Option<String>,
) -> Vec<Write> {
    // Each cgroup kept, the file its limit is in, and the value it gets for a region of a given size.
    let session = (SESSION, "dmem.low", reserve as fn(u64) -> u64);
    let caps = drawing
        .iter()
        .map(|cgroup| (cgroup.as_str(), "dmem.max", cap as fn(u64) -> u64));
    let targets: Vec<_> = std::iter::once(session)
        .chain(caps)
        .filter(|(cgroup, _, _)| read(&file_in(cgroup, "cgroup.controllers")).is_some())
        .collect();
    let mut writes = Vec::new();
    let mut enabled = BTreeSet::new();
    // system.slice always, so a container has its dmem files from the moment it starts, before its start is heard.
    let containers = Some(CONTAINERS)
        .filter(|slice| read(&file_in(slice, "cgroup.controllers")).is_some())
        .into_iter()
        .flat_map(|slice| ancestors(slice).into_iter().chain([slice.to_string()]));
    let ways: Vec<String> = containers
        .chain(targets.iter().flat_map(|(cgroup, _, _)| ancestors(cgroup)))
        .collect();
    for parent in ways {
        let file = file_in(&parent, "cgroup.subtree_control");
        let named = read(&file)
            .is_some_and(|names| names.split_whitespace().any(|name| name == CONTROLLER));
        if !named && enabled.insert(file.clone()) {
            writes.push(Write {
                file,
                line: format!("+{CONTROLLER}"),
            });
        }
    }
    for (cgroup, name, wanted) in &targets {
        let file = file_in(cgroup, name);
        let now = values(&read(&file).unwrap_or_default());
        for region in regions {
            let want = wanted(region.capacity);
            if now.get(&region.name) != Some(&Some(want)) {
                writes.push(Write {
                    file: file.clone(),
                    line: format!("{} {want}", region.name),
                });
            }
        }
    }
    writes
}

/// Each write carried out, the file opened O_NONBLOCK (a cap lowered under what a sandbox holds throttles it rather than
/// waiting on the driver to reclaim) and never created. The writes that failed, each with why.
fn apply(paths: &Paths, writes: &[Write]) -> Vec<String> {
    writes
        .iter()
        .filter_map(|write| {
            let done = fs::OpenOptions::new()
                .write(true)
                .custom_flags(libc::O_NONBLOCK)
                .open(on_disk(paths, &write.file))
                .and_then(|mut file| file.write_all(write.line.as_bytes()));
            done.err().map(|err| {
                format!(
                    "could not write \"{}\" to {}{}: {err}",
                    write.line, CGROUPS, write.file
                )
            })
        })
        .collect()
}

/// One sandbox the service capped: its slug and its container's cgroup.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Capped {
    pub slug: String,
    pub cgroup: String,
}

/// What the service writes to its record: whether it keeps the reserve (and why not), each region with the reserve it
/// keeps, and each sandbox it capped. Pure.
fn record(reason: Option<&str>, regions: &[Region], capped: &[Capped]) -> Value {
    json!({
        "available": reason.is_none(),
        "reason": reason,
        "regions": regions.iter().map(|region| json!({
            "region": region.name,
            "capacity": region.capacity,
            "reserve": reserve(region.capacity),
        })).collect::<Vec<_>>(),
        "sandboxes": capped.iter().map(|sandbox| json!({
            "slug": sandbox.slug,
            "cgroup": sandbox.cgroup,
        })).collect::<Vec<_>>(),
    })
}

/// The sandboxes running now that draw, each with its container's cgroup; one whose cgroup cannot be found is said and
/// left out.
fn drawing(paths: &Paths) -> crate::util::Result<Vec<Capped>> {
    let mut capped = Vec::new();
    for (seen, inspect) in listing::seen_inspected()? {
        let Some(inspect) = inspect.filter(|inspect| seen.running && draws(inspect)) else {
            continue;
        };
        let id = inspect["Id"].as_str().unwrap_or_default();
        let pid = inspect["State"]["Pid"].as_u64().unwrap_or_default();
        let found = fs::read_to_string(paths.at(&format!("/proc/{pid}/cgroup")))
            .ok()
            .and_then(|text| super::mirror::unified_cgroup(&text).map(str::to_string))
            .and_then(|init| container_cgroup(&init, id));
        match found {
            Some(cgroup) => capped.push(Capped {
                slug: seen.slug,
                cgroup,
            }),
            None => crate::ui::warn(&format!(
                "{} draws with this computer's graphics card, but its cgroup could not be found, so it is not held to its share of the card's memory.",
                seen.slug
            )),
        }
    }
    Ok(capped)
}

/// One look: the reserve and every drawing sandbox's cap squared with the card's regions, and the record written. Why it
/// can do nothing is said once, when it changes.
fn pass(paths: &Paths, said: &mut Option<&'static str>) {
    let read = |file: &str| fs::read_to_string(on_disk(paths, file)).ok();
    let found = regions(&read("/dmem.capacity").unwrap_or_default());
    let reason = blocker(read("/cgroup.controllers").as_deref(), &found);
    if reason != *said {
        if let Some(why) = reason {
            crate::ui::warn(why);
        }
        *said = reason;
    }
    let capped = if reason.is_some() {
        Vec::new()
    } else {
        let capped = drawing(paths).unwrap_or_else(|err| {
            crate::ui::warn(&format!(
                "Docker could not list the sandboxes, so only the screen's reserve is kept: {}",
                err.0
            ));
            Vec::new()
        });
        let cgroups: Vec<String> = capped
            .iter()
            .map(|sandbox| sandbox.cgroup.clone())
            .collect();
        for failed in apply(paths, &plan(&found, &cgroups, read)) {
            crate::ui::warn(&format!("Graphics memory: {failed}."));
        }
        capped
    };
    let regions = if reason.is_some() { Vec::new() } else { found };
    if let Err(err) = super::super::write_atomic(
        &record_file(paths),
        format!("{}\n", record(reason, &regions, &capped)).as_bytes(),
    ) {
        crate::ui::warn(&err.0);
    }
}

/// Docker's container starts, the one event that leaves a cgroup with no cap: each one a line, nothing of it read.
const STARTS: [&str; 7] = [
    "events",
    "--filter",
    "type=container",
    "--filter",
    "event=start",
    "--format",
    "{{.ID}}",
];

/// Keep the screen's reserve and each drawing sandbox's cap for as long as the controller service runs (desktop edition):
/// a look now and whenever Docker starts again, and one each time it starts a container (a sandbox created, recreated or
/// restarted is a new cgroup, with no limit).
pub fn keep(paths: &Paths) {
    let paths = paths.clone();
    let mut said = None;
    super::super::events::follow_lines(
        "docker events",
        || crate::docker::command(&STARTS),
        move |heard| match heard {
            super::super::events::Said::Started | super::super::events::Said::Line(_) => {
                pass(&paths, &mut said);
                true
            }
            super::super::events::Said::Missing => {
                crate::ui::warn("docker is not here, so no sandbox is held to its share of the graphics card's memory");
                pass(&paths, &mut said);
                false
            }
        },
    );
}

/* WHAT `ic os screen status` SHOWS OF IT. */

/// The top-level `gpuMemory` of `ic os screen status --json` and each capped sandbox's part of its row, from the
/// service's record and the counters now (`read` answers a file under the cgroup mount): each region with the screen's
/// reserve and what the screen's session holds in it, and each sandbox's cap and use there, None for a cap that reads
/// `max`. A sandbox whose cgroup is gone (it stopped) is left out. Pure but for `read`.
pub fn report_from(
    record: Option<&Value>,
    serving: bool,
    read: impl Fn(&str) -> Option<String>,
) -> (Value, BTreeMap<String, Value>) {
    let unavailable = |why: &str| {
        (
            json!({"available": false, "reason": why, "regions": []}),
            BTreeMap::new(),
        )
    };
    let Some(record) = record.filter(|_| serving) else {
        return unavailable(NOT_SERVING);
    };
    if record["available"] != true {
        return unavailable(record["reason"].as_str().unwrap_or(NOT_SERVING));
    }
    let names: Vec<&str> = record["regions"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|region| region["region"].as_str())
        .collect();
    let session = values(&read(&file_in(SESSION, "dmem.current")).unwrap_or_default());
    let regions: Vec<Value> = record["regions"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|region| {
            let name = region["region"].as_str()?;
            Some(json!({
                "region": name,
                "capacity": region["capacity"].as_u64()?,
                "reserve": region["reserve"].as_u64()?,
                "used": session.get(name).copied().flatten(),
            }))
        })
        .collect();
    let sandboxes = record["sandboxes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|sandbox| {
            let slug = sandbox["slug"].as_str()?;
            let cgroup = sandbox["cgroup"].as_str()?;
            let max = values(&read(&file_in(cgroup, "dmem.max"))?);
            let used = values(&read(&file_in(cgroup, "dmem.current")).unwrap_or_default());
            let rows: Vec<Value> = names
                .iter()
                .map(|name| {
                    json!({
                        "region": name,
                        "max": max.get(*name).copied().flatten(),
                        "used": used.get(*name).copied().flatten(),
                    })
                })
                .collect();
            Some((slug.to_string(), Value::from(rows)))
        })
        .collect();
    (
        json!({"available": true, "reason": null, "regions": regions}),
        sandboxes,
    )
}

/// [`report_from`] on this machine.
pub fn report(paths: &Paths) -> (Value, BTreeMap<String, Value>) {
    report_from(
        super::super::read_json(&record_file(paths)).as_ref(),
        super::serving(paths),
        |file| fs::read_to_string(on_disk(paths, file)).ok(),
    )
}

/// Bytes as a person reads them: GiB with one decimal from 1 GiB, whole MiB below. Pure.
pub fn size(bytes: u64) -> String {
    if bytes >= 1024 * MIB {
        format!("{:.1} GiB", bytes as f64 / (1024 * MIB) as f64)
    } else {
        format!("{} MiB", bytes / MIB)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const GIB: u64 = 1024 * MIB;

    fn region(name: &str, capacity: u64) -> Region {
        Region {
            name: name.into(),
            capacity,
        }
    }

    #[test]
    fn regions_are_the_drm_lines_of_the_roots_capacity_file() {
        let capacity = "drm/0000:03:00.0/vram 8573157376\n\
                        drm/0000:00:02.0/vram0 4294967296\n\
                        accel/0000:05:00.0/hbm 1024\n\
                        drm/ 12\n\
                        drm/0000:04:00.0/vram lots\n\
                        \n";
        assert_eq!(
            regions(capacity),
            vec![
                region("drm/0000:03:00.0/vram", 8573157376),
                region("drm/0000:00:02.0/vram0", 4294967296),
            ]
        );
        assert!(regions("").is_empty(), "no driver registered one");
        assert_eq!(
            values("drm/0000:03:00.0/vram 7499415552\ndrm/0000:00:02.0/vram0 max\nbroken\ndrm/x nope\n"),
            BTreeMap::from([
                ("drm/0000:03:00.0/vram".to_string(), Some(7499415552)),
                ("drm/0000:00:02.0/vram0".to_string(), None),
            ])
        );
    }

    #[test]
    fn the_reserve_is_an_eighth_between_half_a_gib_and_one_never_more_than_half_and_the_cap_is_the_rest(
    ) {
        for (capacity, kept) in [
            (0, 0),
            (256 * MIB, 128 * MIB),
            (512 * MIB, 256 * MIB),
            (GIB, 512 * MIB),
            (2 * GIB, 512 * MIB),
            (4 * GIB, 512 * MIB),
            (6 * GIB, 768 * MIB),
            (8 * GIB, GIB),
            (24 * GIB, GIB),
        ] {
            assert_eq!(reserve(capacity), kept, "{capacity}");
            assert_eq!(cap(capacity), capacity - kept, "{capacity}");
        }
        assert_eq!(size(GIB), "1.0 GiB");
        assert_eq!(size(7 * GIB + GIB / 2), "7.5 GiB");
        assert_eq!(size(512 * MIB), "512 MiB");
    }

    #[test]
    fn nothing_is_done_without_the_controller_or_a_region_and_each_says_why() {
        let vram = [region("drm/0000:03:00.0/vram", 8 * GIB)];
        assert_eq!(
            blocker(
                Some("cpuset cpu io memory hugetlb pids rdma misc dmem\n"),
                &vram
            ),
            None
        );
        assert_eq!(blocker(None, &vram), Some(NO_CONTROLLER));
        assert_eq!(
            blocker(Some("cpu io memory pids"), &vram),
            Some(NO_CONTROLLER)
        );
        assert_eq!(blocker(Some("cpu dmemx"), &vram), Some(NO_CONTROLLER));
        assert_eq!(blocker(Some("cpu dmem"), &[]), Some(NO_REGION));
        assert!(NO_REGION.contains("i915") && NO_REGION.contains("amdgpu"));
    }

    #[test]
    fn a_container_draws_when_it_runs_outside_a_microvm_with_a_drm_device_or_privileged() {
        let inspect = |devices: Value, privileged: bool, runtime: &str, pid: u64| json!({"Id": "abc", "State": {"Pid": pid}, "HostConfig": {"Devices": devices, "Privileged": privileged, "Runtime": runtime}});
        let render = json!([{"PathOnHost": "/dev/dri/renderD128", "PathInContainer": "/dev/dri/renderD128", "CgroupPermissions": "rwm"}]);
        assert!(draws(&inspect(render.clone(), false, "runc", 42)));
        assert!(draws(&inspect(
            json!([{"PathOnHost": "/dev/dri"}]),
            false,
            "runc",
            42
        )));
        assert!(
            draws(&inspect(json!(null), true, "runc", 42)),
            "privileged sees every device"
        );
        assert!(!draws(&inspect(
            json!([{"PathOnHost": "/dev/kvm"}]),
            false,
            "runc",
            42
        )));
        assert!(!draws(&inspect(json!(null), false, "runc", 42)));
        assert!(!draws(&inspect(
            json!([{"PathOnHost": "/dev/driver"}]),
            false,
            "runc",
            42
        )));
        assert!(
            !draws(&inspect(render.clone(), false, "kata", 42)),
            "a microVM reaches no GPU"
        );
        assert!(!draws(&inspect(render, false, "runc", 0)), "not running");
    }

    const ID: &str = "4f3c2b1a0e9d8c7b6a5f4e3d2c1b0a9f8e7d6c5b4a3f2e1d0c9b8a7f6e5d4c3b";

    #[test]
    fn a_containers_cgroup_is_the_shortest_prefix_named_for_it() {
        let scope = format!("/system.slice/docker-{ID}.scope");
        assert_eq!(container_cgroup(&scope, ID), Some(scope.clone()));
        // Its init moved into a cgroup of the sandbox's own, or one the sandbox named after the container itself.
        assert_eq!(
            container_cgroup(&format!("{scope}/init"), ID),
            Some(scope.clone())
        );
        assert_eq!(
            container_cgroup(&format!("{scope}/daemon/docker-{ID}.scope"), ID),
            Some(scope.clone())
        );
        // Docker's cgroupfs driver.
        assert_eq!(
            container_cgroup(&format!("/docker/{ID}"), ID),
            Some(format!("/docker/{ID}"))
        );
        // Not this container's, not a path, or not an id.
        assert_eq!(
            container_cgroup("/system.slice/docker-0123456789ab.scope", ID),
            None
        );
        assert_eq!(container_cgroup("/", ID), None);
        assert_eq!(
            container_cgroup(&format!("system.slice/docker-{ID}.scope"), ID),
            None
        );
        assert_eq!(
            container_cgroup(&format!("/system.slice/../docker-{ID}.scope"), ID),
            None
        );
        assert_eq!(container_cgroup("/system.slice/docker-.scope", ""), None);
        assert_eq!(container_cgroup("/x/../../etc", "../../etc"), None);
    }

    #[test]
    fn the_controller_is_enabled_from_the_root_down_to_each_parent() {
        assert_eq!(ancestors("/user.slice"), vec!["/"]);
        assert_eq!(
            ancestors(&format!("/system.slice/docker-{ID}.scope")),
            vec!["/", "/system.slice"]
        );
        assert_eq!(ancestors(&format!("/docker/{ID}")), vec!["/", "/docker"]);
        assert_eq!(
            file_in("/", "cgroup.subtree_control"),
            "/cgroup.subtree_control"
        );
        assert_eq!(file_in("/user.slice", "dmem.low"), "/user.slice/dmem.low");
    }

    /// A cgroup tree as systemd leaves it at boot: its five controllers enabled, dmem nowhere.
    fn booted(sandbox: &str) -> BTreeMap<String, String> {
        BTreeMap::from([
            (
                "/cgroup.controllers".into(),
                "cpuset cpu io memory hugetlb pids rdma misc dmem\n".into(),
            ),
            (
                "/cgroup.subtree_control".into(),
                "cpuset cpu io memory pids\n".into(),
            ),
            (
                "/system.slice/cgroup.controllers".into(),
                "cpuset cpu io memory pids\n".into(),
            ),
            (
                "/system.slice/cgroup.subtree_control".into(),
                "cpu io memory pids\n".into(),
            ),
            (
                "/user.slice/cgroup.controllers".into(),
                "cpuset cpu io memory pids\n".into(),
            ),
            (
                "/user.slice/cgroup.subtree_control".into(),
                "cpu memory pids\n".into(),
            ),
            (
                format!("{sandbox}/cgroup.controllers"),
                "cpu io memory pids\n".into(),
            ),
        ])
    }

    fn reader(tree: &BTreeMap<String, String>) -> impl Fn(&str) -> Option<String> + '_ {
        |file: &str| tree.get(file).cloned()
    }

    #[test]
    fn the_plan_enables_the_controller_on_the_way_then_keeps_the_reserve_and_caps_each_region() {
        let sandbox = format!("/system.slice/docker-{ID}.scope");
        let regions = [
            region("drm/0000:03:00.0/vram", 8 * GIB),
            region("drm/0000:00:02.0/vram0", 2 * GIB),
        ];
        let write = |file: &str, line: &str| Write {
            file: file.into(),
            line: line.into(),
        };
        let tree = booted(&sandbox);
        assert_eq!(
            plan(&regions, std::slice::from_ref(&sandbox), reader(&tree)),
            vec![
                write("/cgroup.subtree_control", "+dmem"),
                write("/system.slice/cgroup.subtree_control", "+dmem"),
                write("/user.slice/dmem.low", "drm/0000:03:00.0/vram 1073741824"),
                write("/user.slice/dmem.low", "drm/0000:00:02.0/vram0 536870912"),
                write(
                    &format!("{sandbox}/dmem.max"),
                    "drm/0000:03:00.0/vram 7516192768"
                ),
                write(
                    &format!("{sandbox}/dmem.max"),
                    "drm/0000:00:02.0/vram0 1610612736"
                ),
            ]
        );
        // Never user.slice's own subtree, nor anything inside the container, nor a cgroup that is not there.
        let gone = format!("/system.slice/docker-{}.scope", "9".repeat(64));
        let writes = plan(&regions, &[sandbox.clone(), gone.clone()], reader(&tree));
        assert!(writes
            .iter()
            .all(|write| !write.file.starts_with("/user.slice/cgroup")
                && !write.file.starts_with(&format!("{sandbox}/cgroup"))
                && !write.file.starts_with(&gone)));
        // Once all is so, nothing is written again; a value changed by someone else is put back, alone.
        let mut kept = tree.clone();
        kept.insert(
            "/cgroup.subtree_control".into(),
            "cpuset cpu io memory pids dmem\n".into(),
        );
        kept.insert(
            "/system.slice/cgroup.subtree_control".into(),
            "cpu io memory pids dmem\n".into(),
        );
        kept.insert(
            "/user.slice/dmem.low".into(),
            "drm/0000:03:00.0/vram 1073741824\ndrm/0000:00:02.0/vram0 536870912\n".into(),
        );
        kept.insert(
            format!("{sandbox}/dmem.max"),
            "drm/0000:03:00.0/vram 7516192768\ndrm/0000:00:02.0/vram0 1610612736\n".into(),
        );
        assert_eq!(
            plan(&regions, std::slice::from_ref(&sandbox), reader(&kept)),
            Vec::new()
        );
        kept.insert(
            format!("{sandbox}/dmem.max"),
            "drm/0000:03:00.0/vram max\ndrm/0000:00:02.0/vram0 1610612736\n".into(),
        );
        assert_eq!(
            plan(&regions, std::slice::from_ref(&sandbox), reader(&kept)),
            vec![write(
                &format!("{sandbox}/dmem.max"),
                "drm/0000:03:00.0/vram 7516192768"
            )]
        );
        // With no sandbox drawing, the reserve, and the controller in system.slice for the next one to start.
        assert_eq!(
            plan(&regions[..1], &[], reader(&tree)),
            vec![
                write("/cgroup.subtree_control", "+dmem"),
                write("/system.slice/cgroup.subtree_control", "+dmem"),
                write("/user.slice/dmem.low", "drm/0000:03:00.0/vram 1073741824"),
            ]
        );
        // Docker's cgroupfs driver: its /docker on the way as well.
        let cgroupfs = format!("/docker/{ID}");
        let mut other = tree.clone();
        other.insert(
            "/docker/cgroup.subtree_control".into(),
            "cpu memory pids\n".into(),
        );
        other.insert(
            format!("{cgroupfs}/cgroup.controllers"),
            "cpu memory pids\n".into(),
        );
        assert_eq!(
            plan(
                &regions[..1],
                std::slice::from_ref(&cgroupfs),
                reader(&other)
            )[..3],
            [
                write("/cgroup.subtree_control", "+dmem"),
                write("/system.slice/cgroup.subtree_control", "+dmem"),
                write("/docker/cgroup.subtree_control", "+dmem"),
            ]
        );
    }

    #[test]
    fn writes_land_in_the_files_under_the_mount_and_a_missing_file_is_said_not_made() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::under(dir.path());
        let mount = dir.path().join("sys/fs/cgroup");
        fs::create_dir_all(mount.join("user.slice")).unwrap();
        fs::write(mount.join("cgroup.subtree_control"), "").unwrap();
        fs::write(mount.join("user.slice/dmem.low"), "").unwrap();
        let failed = apply(
            &paths,
            &[
                Write {
                    file: "/cgroup.subtree_control".into(),
                    line: "+dmem".into(),
                },
                Write {
                    file: "/user.slice/dmem.low".into(),
                    line: "drm/0000:03:00.0/vram 1073741824".into(),
                },
                Write {
                    file: "/system.slice/dmem.max".into(),
                    line: "drm/0000:03:00.0/vram 1".into(),
                },
            ],
        );
        assert_eq!(
            fs::read_to_string(mount.join("cgroup.subtree_control")).unwrap(),
            "+dmem"
        );
        assert_eq!(
            fs::read_to_string(mount.join("user.slice/dmem.low")).unwrap(),
            "drm/0000:03:00.0/vram 1073741824"
        );
        assert_eq!(failed.len(), 1);
        assert!(
            failed[0].contains("/sys/fs/cgroup/system.slice/dmem.max"),
            "{failed:?}"
        );
        assert!(!mount.join("system.slice").exists());
    }

    #[test]
    fn status_reads_the_record_and_the_counters_now() {
        let sandbox = format!("/system.slice/docker-{ID}.scope");
        let regions = [region("drm/0000:03:00.0/vram", 8 * GIB)];
        let capped = [
            Capped {
                slug: "work".into(),
                cgroup: sandbox.clone(),
            },
            Capped {
                slug: "stopped".into(),
                cgroup: "/system.slice/docker-gone.scope".into(),
            },
        ];
        let written = record(None, &regions, &capped);
        let tree = BTreeMap::from([
            (
                "/user.slice/dmem.current".to_string(),
                "drm/0000:03:00.0/vram 402653184\n".to_string(),
            ),
            (
                format!("{sandbox}/dmem.max"),
                "drm/0000:03:00.0/vram 7516192768\n".to_string(),
            ),
            (
                format!("{sandbox}/dmem.current"),
                "drm/0000:03:00.0/vram 1073741824\n".to_string(),
            ),
        ]);
        let (top, rows) = report_from(Some(&written), true, reader(&tree));
        assert_eq!(
            top,
            json!({"available": true, "reason": null, "regions": [
                {"region": "drm/0000:03:00.0/vram", "capacity": 8589934592u64, "reserve": 1073741824, "used": 402653184}
            ]})
        );
        assert_eq!(
            rows,
            BTreeMap::from([(
                "work".to_string(),
                json!([{"region": "drm/0000:03:00.0/vram", "max": 7516192768u64, "used": 1073741824}])
            )])
        );
        // A cap that reads max is shown as none.
        let mut lifted = tree.clone();
        lifted.insert(
            format!("{sandbox}/dmem.max"),
            "drm/0000:03:00.0/vram max\n".into(),
        );
        assert_eq!(
            report_from(Some(&written), true, reader(&lifted)).1["work"][0]["max"],
            Value::Null
        );
        // Not serving, a record that says why not, or none at all.
        let none = json!({"available": false, "reason": NOT_SERVING, "regions": []});
        assert_eq!(report_from(Some(&written), false, reader(&tree)).0, none);
        assert_eq!(report_from(None, true, reader(&tree)).0, none);
        let blocked = record(Some(NO_REGION), &[], &[]);
        assert_eq!(
            report_from(Some(&blocked), true, reader(&tree)),
            (
                json!({"available": false, "reason": NO_REGION, "regions": []}),
                BTreeMap::new()
            )
        );
    }
}
