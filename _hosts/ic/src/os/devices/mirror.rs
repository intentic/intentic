use std::collections::{BTreeMap, BTreeSet};
use std::ffi::CString;
use std::fs::{self, File};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{FileTypeExt, MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde_json::Value;

use super::Paths;
use crate::sandbox::listing;
use crate::util::{bail, Fail, Result};

/* THE CONTROLLER SERVICE: `ic os devices serve`, root (intentic-input.service), on either edition. It keeps each folder
under /run/intentic/input, which a sandbox granted controllers has as its /dev/input, holding a device file for every game
controller plugged in now and nothing else, made with mknod under the kernel's own name and number (`event17`, 13:81).

What a controller is comes from udev's record of the input device a file belongs to (`/run/udev/data/+input:input42`),
never from the file's minor alone: the kernel numbers each plugged-in input device once (`input42`) and never again, but
hands a freed minor to the next device that asks, so a minor that was a gamepad's can be a keyboard's a moment after
the gamepad is unplugged. The service watches /dev/input, where the kernel removes a device's file before it frees the
minor, and udev's records, so it takes a file away the moment its device goes and checks the device behind every file
it keeps on every look.

The rest of the window is closed by taking back what a sandbox holds open (`sweep`). A file opened in the instant between
a minor's reuse and its removal, or opened before the owner withdrew the grant, would keep reading. Every few seconds,
and right after anything was taken away, each process in a container that was given the controllers' cgroup rule has
every input file it holds checked: one that reaches a device that is not a controller of a sandbox granted them now is
revoked (evdev's EVIOCREVOKE, on a copy of its descriptor taken with pidfd_getfd), after which it reads nothing. A
joystick-interface file (`js*`) cannot be revoked; its minors only ever belong to joysticks, so all one can still read
after a withdrawal is that joystick, until the program closes it. */

/// The input core's character major: evdev, joydev and mousedev files all carry it.
const INPUT_MAJOR: u32 = 13;

/// The cgroup rule the run line gives a sandbox granted controllers, as `docker inspect` reports it back.
pub const CGROUP_RULE: &str = "c 13:* rw";

/// How often the service looks without being woken, and takes back what is held open.
const POLL: Duration = Duration::from_secs(5);
const SWEEP_EVERY: Duration = Duration::from_secs(10);

/// One input device file the kernel has now, as sysfs says: its name, its minor, and the input device it belongs to.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Node {
    name: String,
    minor: u32,
    /// `input42`: numbered once per plug-in, so a later device that takes the same minor is a different one.
    device: String,
}

/// Whether a /sys/class/input entry is one a controller is read through: `eventN` (evdev) or `jsN` (the joystick
/// interface). Never `mouseN`, `mice` or an `inputN` device itself. Pure.
fn is_handed_name(name: &str) -> bool {
    ["event", "js"].iter().any(|prefix| {
        name.strip_prefix(prefix).is_some_and(|number| {
            !number.is_empty() && number.bytes().all(|byte| byte.is_ascii_digit())
        })
    })
}

/// The minor in sysfs's `dev` file (`13:81`), for the input major only. Pure.
fn input_minor(dev: &str) -> Option<u32> {
    let (major, minor) = dev.trim().split_once(':')?;
    if major.parse::<u32>().ok()? != INPUT_MAJOR {
        return None;
    }
    minor.parse().ok()
}

/// What udev marks a keyboard, mouse or other pointer with: a device carrying any of these is no controller, whatever
/// else it says, since a node that reports both could carry the owner's keystrokes.
const NOT_A_CONTROLLER: &[&str] = &[
    "ID_INPUT_KEYBOARD",
    "ID_INPUT_MOUSE",
    "ID_INPUT_TOUCHPAD",
    "ID_INPUT_TOUCHSCREEN",
    "ID_INPUT_TABLET",
    "ID_INPUT_POINTINGSTICK",
    "ID_INPUT_TRACKBALL",
];

/// Whether udev's record of an input device marks it a game controller: `ID_INPUT_JOYSTICK=1` and none of the above.
/// `ID_INPUT_KEY` is no bar: a gamepad's buttons are keys to the kernel. Pure.
fn is_controller(udev: &str) -> bool {
    let marks: BTreeSet<&str> = udev
        .lines()
        .filter_map(|line| line.strip_prefix("E:")?.strip_suffix("=1"))
        .collect();
    marks.contains("ID_INPUT_JOYSTICK") && !NOT_A_CONTROLLER.iter().any(|mark| marks.contains(mark))
}

/// Every input device file the kernel has now that a controller is read through, each with whether udev marks its
/// device a controller (no record yet: not one, until udev has written it).
fn host_nodes(paths: &Paths) -> Vec<(Node, bool)> {
    let class = paths.at("/sys/class/input");
    let Ok(entries) = fs::read_dir(&class) else {
        return Vec::new();
    };
    let mut nodes: Vec<(Node, bool)> = entries
        .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
        .filter(|name| is_handed_name(name))
        .filter_map(|name| {
            let entry = class.join(&name);
            let minor = input_minor(&fs::read_to_string(entry.join("dev")).ok()?)?;
            let device = fs::read_link(entry.join("device"))
                .ok()?
                .file_name()?
                .to_str()?
                .to_string();
            if !device.starts_with("input") {
                return None;
            }
            let record = paths.at(&format!("/run/udev/data/+input:{device}"));
            let controller = fs::read_to_string(record).is_ok_and(|udev| is_controller(&udev));
            Some((
                Node {
                    name,
                    minor,
                    device,
                },
                controller,
            ))
        })
        .collect();
    nodes.sort_by(|a, b| a.0.name.cmp(&b.0.name));
    nodes
}

/// What is in one sandbox's folder now: each entry's name, and its minor when it is an input device file.
type Folder = BTreeMap<String, Option<u32>>;

/// What the service made and for which device: (slug, file name) → the node. Forgotten when it stops, which is why
/// it starts by emptying every folder.
type Made = BTreeMap<(String, String), Node>;

/// The files to take away and the ones to make, in that order.
#[derive(Debug, Default, PartialEq, Eq)]
struct Plan {
    remove: Vec<(String, String)>,
    make: Vec<(String, Node)>,
}

/// What squares every folder with the controllers plugged in and the sandboxes granted them. A file stays only when it
/// is one this service made for the very device still plugged in under that name and minor; everything else goes,
/// including whatever it did not make. Pure.
fn plan(
    nodes: &[(Node, bool)],
    granted: &BTreeSet<String>,
    folders: &BTreeMap<String, Folder>,
    made: &Made,
) -> Plan {
    let wanted: BTreeMap<(String, String), &Node> = granted
        .iter()
        .flat_map(|slug| {
            nodes
                .iter()
                .filter(|(_, controller)| *controller)
                .map(move |(node, _)| ((slug.clone(), node.name.clone()), node))
        })
        .collect();
    let mut plan = Plan::default();
    let mut kept = BTreeSet::new();
    for (slug, folder) in folders {
        for (name, minor) in folder {
            let key = (slug.clone(), name.clone());
            let keep = wanted
                .get(&key)
                .is_some_and(|node| made.get(&key) == Some(*node) && *minor == Some(node.minor));
            if keep {
                kept.insert(key);
            } else {
                plan.remove.push(key);
            }
        }
    }
    for ((slug, _), node) in wanted.iter().filter(|(key, _)| !kept.contains(*key)) {
        plan.make.push((slug.clone(), (*node).clone()));
    }
    plan
}

/// Each sandbox folder under the root, with what is in it. Anything that is not a folder named for a slug is left out.
fn folders(root: &Path) -> BTreeMap<String, Folder> {
    let Ok(entries) = fs::read_dir(root) else {
        return BTreeMap::new();
    };
    entries
        .filter_map(|entry| {
            let entry = entry.ok()?;
            let slug = entry.file_name().into_string().ok()?;
            let kind = entry.file_type().ok()?;
            if !kind.is_dir() || !crate::sandbox::is_slug(&slug) {
                return None;
            }
            let folder = fs::read_dir(entry.path())
                .into_iter()
                .flatten()
                .filter_map(|file| {
                    let file = file.ok()?;
                    let name = file.file_name().into_string().ok()?;
                    let metadata = file.metadata().ok()?;
                    let minor = (metadata.file_type().is_char_device()
                        && libc::major(metadata.rdev()) == INPUT_MAJOR)
                        .then(|| libc::minor(metadata.rdev()));
                    Some((name, minor))
                })
                .collect();
            Some((slug, folder))
        })
        .collect()
}

/// A device file for the input device `minor`, readable and writable by every user in the one container that sees it
/// (writing is how a game sets a gamepad's rumble).
fn make_node(path: &Path, minor: u32) -> std::io::Result<()> {
    let name = CString::new(path.as_os_str().as_bytes())
        .map_err(|_| std::io::Error::from(std::io::ErrorKind::InvalidInput))?;
    let device = libc::makedev(INPUT_MAJOR, minor);
    // SAFETY: a NUL-terminated path the call only reads.
    if unsafe { libc::mknod(name.as_ptr(), libc::S_IFCHR | 0o600, device) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    // Set after, not through mknod's mode, which the process umask would trim.
    fs::set_permissions(path, fs::Permissions::from_mode(0o666))
}

/// The plan carried out. True when anything was taken away, which is what calls for a sweep.
fn apply(root: &Path, plan: &Plan, made: &mut Made) -> bool {
    for (slug, name) in &plan.remove {
        let path = root.join(slug).join(name);
        let gone = fs::remove_file(&path).or_else(|_| fs::remove_dir_all(&path));
        if let Err(err) = gone {
            crate::ui::warn(&format!("Could not take {} away: {err}.", path.display()));
        }
        made.remove(&(slug.clone(), name.clone()));
    }
    for (slug, node) in &plan.make {
        let folder = root.join(slug);
        // A folder is never removed, only emptied: a container keeps the one it was created with.
        let made_folder = match fs::create_dir(&folder) {
            Err(err) if err.kind() != std::io::ErrorKind::AlreadyExists => Err(err),
            _ => fs::set_permissions(&folder, fs::Permissions::from_mode(0o755)),
        };
        let result = made_folder.and_then(|()| make_node(&folder.join(&node.name), node.minor));
        match result {
            Ok(()) => {
                made.insert((slug.clone(), node.name.clone()), node.clone());
            }
            Err(err) => crate::ui::warn(&format!(
                "Could not hand {} the controller {}: {err}.",
                slug, node.name
            )),
        }
    }
    !plan.remove.is_empty()
}

/* TAKING BACK WHAT IS HELD OPEN. */

/// The init process of a container given the controllers' cgroup rule, from its `docker inspect`; None for any other,
/// a privileged one included (it sees every device anyway, and its own are not this service's to take). Pure.
fn handed_pid(inspect: &Value) -> Option<u32> {
    let host = &inspect["HostConfig"];
    let ruled = host["DeviceCgroupRules"]
        .as_array()?
        .iter()
        .any(|rule| rule.as_str() == Some(CGROUP_RULE));
    let pid = inspect["State"]["Pid"].as_u64().filter(|pid| *pid > 0)?;
    (ruled && host["Privileged"] != true)
        .then(|| u32::try_from(pid).ok())
        .flatten()
}

/// A process's cgroup (v2) from its /proc/<pid>/cgroup, never the root one, which would be every process. Pure.
pub(super) fn unified_cgroup(text: &str) -> Option<&str> {
    text.lines()
        .find_map(|line| line.strip_prefix("0::"))
        .map(str::trim)
        .filter(|path| path.starts_with('/') && *path != "/")
}

/// Every process in the cgroup `path` and the ones below it (a sandbox makes its own beneath its container's).
fn cgroup_pids(paths: &Paths, path: &str) -> Vec<u32> {
    let mut pids = Vec::new();
    let mut pending = vec![paths
        .at("/sys/fs/cgroup")
        .join(path.trim_start_matches('/'))];
    while let Some(dir) = pending.pop() {
        if let Ok(text) = fs::read_to_string(dir.join("cgroup.procs")) {
            pids.extend(
                text.lines()
                    .filter_map(|line| line.trim().parse::<u32>().ok()),
            );
        }
        for entry in fs::read_dir(&dir).into_iter().flatten().flatten() {
            if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                pending.push(entry.path());
            }
        }
    }
    pids
}

/// Whether a sandbox may keep an input file it holds open on the device `minor`: only one granted controllers, and only
/// while the device now holding that minor is a controller. A file left from a device since unplugged reads nothing
/// either way. Pure.
fn keeps(minor: u32, granted: bool, nodes: &[(Node, bool)]) -> bool {
    granted
        && nodes
            .iter()
            .any(|(node, controller)| *controller && node.minor == minor)
}

/// evdev's revoke: `_IOW('E', 0x91, int)`, the same number on x86_64 and aarch64.
const EVIOCREVOKE: u32 = 0x4004_4591;

/// Revoke the input file `fd` of process `pid`, through a copy of it. Ok(false) when its device is gone already.
fn revoke(pid: u32, fd: i32) -> std::io::Result<bool> {
    // SAFETY: plain syscalls on integers; every descriptor opened here is closed here.
    unsafe {
        let pidfd = libc::syscall(libc::SYS_pidfd_open, pid as libc::pid_t, 0) as libc::c_int;
        if pidfd < 0 {
            return Err(std::io::Error::last_os_error());
        }
        let ours = libc::syscall(libc::SYS_pidfd_getfd, pidfd, fd, 0) as libc::c_int;
        let copied = std::io::Error::last_os_error();
        libc::close(pidfd);
        if ours < 0 {
            return Err(copied);
        }
        let done = libc::ioctl(ours, EVIOCREVOKE as _, 0);
        let said = std::io::Error::last_os_error();
        libc::close(ours);
        match done {
            0 => Ok(true),
            _ if said.raw_os_error() == Some(libc::ENODEV) => Ok(false),
            _ => Err(said),
        }
    }
}

/// Take back every input file a sandbox given the controllers' rule holds that it may not keep.
fn sweep(paths: &Paths, nodes: &[(Node, bool)], granted: &BTreeSet<String>) {
    let Ok(sandboxes) = listing::seen_inspected() else {
        return;
    };
    for (seen, inspect) in sandboxes {
        let Some(init) = inspect
            .as_ref()
            .filter(|_| seen.running)
            .and_then(handed_pid)
        else {
            continue;
        };
        let Some(cgroup) = fs::read_to_string(format!("/proc/{init}/cgroup")).ok() else {
            continue;
        };
        let Some(path) = unified_cgroup(&cgroup) else {
            continue;
        };
        let granted = granted.contains(&seen.slug);
        for pid in cgroup_pids(paths, path) {
            for entry in fs::read_dir(format!("/proc/{pid}/fd"))
                .into_iter()
                .flatten()
                .flatten()
            {
                let Some(fd) = entry
                    .file_name()
                    .to_str()
                    .and_then(|fd| fd.parse::<i32>().ok())
                else {
                    continue;
                };
                let Ok(metadata) = fs::metadata(entry.path()) else {
                    continue;
                };
                if !metadata.file_type().is_char_device()
                    || libc::major(metadata.rdev()) != INPUT_MAJOR
                {
                    continue;
                }
                let minor = libc::minor(metadata.rdev());
                if keeps(minor, granted, nodes) {
                    continue;
                }
                match revoke(pid, fd) {
                    Ok(true) => crate::ui::warn(&format!(
                        "Took back the input device 13:{minor} that {} held open: it is not one of its game controllers now.",
                        seen.slug
                    )),
                    Ok(false) => {}
                    Err(err) => crate::ui::warn(&format!(
                        "{} holds the input device 13:{minor} open and it could not be taken back: {err}.",
                        seen.slug
                    )),
                }
            }
        }
    }
}

/* WAKING WHEN SOMETHING CHANGES. */

/// inotify on the folders whose changes matter: /dev/input (the kernel removes a device's file there before it frees
/// its minor), udev's records (a controller is known once its record is written) and the grants' folder.
struct Watch {
    fd: libc::c_int,
}

impl Watch {
    fn new(folders: &[PathBuf]) -> Option<Watch> {
        // SAFETY: plain syscalls; the descriptor is owned by the Watch, which closes it.
        let fd = unsafe { libc::inotify_init1(libc::IN_CLOEXEC | libc::IN_NONBLOCK) };
        if fd < 0 {
            return None;
        }
        let watch = Watch { fd };
        let mask = libc::IN_CREATE
            | libc::IN_DELETE
            | libc::IN_MOVED_TO
            | libc::IN_MOVED_FROM
            | libc::IN_CLOSE_WRITE
            | libc::IN_ATTRIB;
        for folder in folders {
            if let Ok(path) = CString::new(folder.as_os_str().as_bytes()) {
                // SAFETY: a NUL-terminated path the call only reads. A folder that is not there is not watched.
                unsafe { libc::inotify_add_watch(watch.fd, path.as_ptr(), mask) };
            }
        }
        Some(watch)
    }

    /// Until something changed in a watched folder, or `limit` passed (`None`: no limit); every event waiting is read
    /// and dropped, since each look reads everything again.
    fn wait(&self, limit: Option<Duration>) {
        let mut ready = libc::pollfd {
            fd: self.fd,
            events: libc::POLLIN,
            revents: 0,
        };
        let millis = limit.map_or(-1, |limit| {
            libc::c_int::try_from(limit.as_millis()).unwrap_or(libc::c_int::MAX)
        });
        let mut buffer = [0u8; 4096];
        // SAFETY: one pollfd, and a buffer the read fills up to its length.
        unsafe {
            libc::poll(&mut ready, 1, millis);
            while libc::read(self.fd, buffer.as_mut_ptr().cast(), buffer.len()) > 0 {}
        }
    }
}

impl Drop for Watch {
    fn drop(&mut self) {
        // SAFETY: the Watch's own descriptor, closed once.
        unsafe { libc::close(self.fd) };
    }
}

/// How long the service may block on its watch before the next sweep is due: no limit while no sandbox holds the
/// grant (nothing to revoke, and a new grant wakes the watch), else what is left of SWEEP_EVERY. Pure.
fn sweep_due(none_granted: bool, since_sweep: Option<Duration>) -> Option<Duration> {
    if none_granted {
        return None;
    }
    Some(since_sweep.map_or(Duration::ZERO, |since| SWEEP_EVERY.saturating_sub(since)))
}

/// `ic os devices serve`: keep every sandbox's controller folder square with what is plugged in and granted, until
/// stopped. Root only: making a device file takes CAP_MKNOD.
pub fn serve() -> Result<()> {
    // SAFETY: reads the process's effective uid, nothing else.
    if unsafe { libc::geteuid() } != 0 {
        bail!("The game controller service makes device files, which takes root: it runs as intentic-input.service.");
    }
    let paths = Paths::here();
    let lock_path = super::serve_lock(&paths);
    if let Some(parent) = lock_path.parent() {
        fs::create_dir_all(parent).map_err(|err| Fail(err.to_string()))?;
    }
    let lock = File::create(&lock_path).map_err(|err| Fail(err.to_string()))?;
    lock.try_lock().map_err(|err| {
        Fail(format!(
            "The game controller service is already running, or its lock is unavailable: {err}."
        ))
    })?;
    let root = super::input_root(&paths);
    let grants_folder = super::grants_file(&paths)
        .parent()
        .map_or_else(|| paths.at("/var/lib/intentic-os"), Path::to_path_buf);
    let watch = Watch::new(&[
        paths.at("/dev/input"),
        paths.at("/run/udev/data"),
        grants_folder,
    ]);
    if watch.is_none() {
        crate::ui::warn("The game controller service cannot watch for devices; it looks every few seconds instead.");
    }
    // The screen's share of the graphics card's memory, on a thread of its own that wakes on Docker's container starts.
    if super::super::has_screen(&paths) {
        super::gpu_memory::keep(&paths);
    }
    let mut made = Made::new();
    let mut swept: Option<Instant> = None;
    let mut unmounted_said = false;
    // allow(product-polling): each pass blocks on inotify (/dev/input, udev's records, the grants' folder). Two timers
    // remain. The sweep runs every SWEEP_EVERY, and only while some sandbox holds the grant: a container opening an
    // input file announces nothing, and a handle it should no longer hold must be revoked. The other is POLL, only when
    // inotify is unavailable or the tmpfs is not mounted yet (/proc/self/mountinfo is not watched).
    loop {
        let mounted = fs::read_to_string("/proc/self/mountinfo")
            .is_ok_and(|mounts| super::opens_devices(&mounts, &root.display().to_string()));
        let mut next = Some(POLL);
        if mounted {
            unmounted_said = false;
            let nodes = host_nodes(&paths);
            let granted = super::grants(&paths).controllers;
            let plan = plan(&nodes, &granted, &folders(&root), &made);
            let removed = apply(&root, &plan, &mut made);
            if removed || swept.is_none_or(|at| at.elapsed() >= SWEEP_EVERY) {
                sweep(&paths, &nodes, &granted);
                swept = Some(Instant::now());
            }
            next = sweep_due(granted.is_empty(), swept.map(|at| at.elapsed()));
        } else if !unmounted_said {
            crate::ui::warn(&format!(
                "{} is not the tmpfs run-intentic-input.mount puts there, so no sandbox is handed a controller.",
                root.display()
            ));
            unmounted_said = true;
        }
        match &watch {
            Some(watch) => watch.wait(next),
            None => std::thread::sleep(POLL),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_service_blocks_on_events_unless_a_granted_sandbox_is_due_a_sweep() {
        assert_eq!(sweep_due(true, Some(Duration::from_secs(3))), None);
        assert_eq!(sweep_due(true, None), None);
        assert_eq!(
            sweep_due(false, Some(Duration::from_secs(3))),
            Some(SWEEP_EVERY - Duration::from_secs(3))
        );
        assert_eq!(
            sweep_due(false, Some(SWEEP_EVERY * 2)),
            Some(Duration::ZERO)
        );
        assert_eq!(sweep_due(false, None), Some(Duration::ZERO));
    }

    fn node(name: &str, minor: u32, device: &str) -> Node {
        Node {
            name: name.into(),
            minor,
            device: device.into(),
        }
    }

    fn slugs(names: &[&str]) -> BTreeSet<String> {
        names.iter().map(|name| name.to_string()).collect()
    }

    #[test]
    fn only_event_and_joystick_files_are_handed_never_mice_or_input_devices() {
        for (name, handed) in [
            ("event17", true),
            ("event0", true),
            ("js0", true),
            ("js12", true),
            ("mouse0", false),
            ("mice", false),
            ("input42", false),
            ("event", false),
            ("js", false),
            ("event1a", false),
            ("by-id", false),
        ] {
            assert_eq!(is_handed_name(name), handed, "{name}");
        }
        assert_eq!(input_minor("13:81\n"), Some(81));
        assert_eq!(input_minor("13:300"), Some(300));
        assert_eq!(input_minor("10:223"), None, "uinput is never an input file");
        assert_eq!(input_minor("226:128"), None);
        assert_eq!(input_minor("garbage"), None);
    }

    #[test]
    fn a_controller_is_what_udev_marks_a_joystick_and_nothing_that_types_or_points() {
        let gamepad = "I:1234\nE:ID_INPUT=1\nE:ID_INPUT_JOYSTICK=1\nE:ID_INPUT_KEY=1\nG:seat\n";
        assert!(is_controller(gamepad));
        for not_one in [
            "E:ID_INPUT=1\nE:ID_INPUT_KEYBOARD=1\nE:ID_INPUT_KEY=1\n",
            "E:ID_INPUT=1\nE:ID_INPUT_MOUSE=1\n",
            // A device that claims both could carry the owner's keystrokes.
            "E:ID_INPUT=1\nE:ID_INPUT_JOYSTICK=1\nE:ID_INPUT_KEYBOARD=1\n",
            "E:ID_INPUT=1\nE:ID_INPUT_JOYSTICK=1\nE:ID_INPUT_MOUSE=1\n",
            "E:ID_INPUT=1\nE:ID_INPUT_JOYSTICK=1\nE:ID_INPUT_TOUCHPAD=1\n",
            "E:ID_INPUT=1\nE:ID_INPUT_ACCELEROMETER=1\n",
            "E:ID_INPUT_JOYSTICK=0\n",
            "E:NOT_ID_INPUT_JOYSTICK=1\n",
            "",
        ] {
            assert!(!is_controller(not_one), "{not_one:?}");
        }
    }

    #[test]
    fn host_nodes_come_from_sysfs_and_udevs_record_of_the_device_not_the_minor() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::under(dir.path());
        let class = dir.path().join("sys/class/input");
        let data = dir.path().join("run/udev/data");
        fs::create_dir_all(&data).unwrap();
        let add = |name: &str, dev: &str, device: &str| {
            let entry = class.join(name);
            fs::create_dir_all(&entry).unwrap();
            fs::write(entry.join("dev"), format!("{dev}\n")).unwrap();
            std::os::unix::fs::symlink(format!("../../{device}"), entry.join("device")).unwrap();
        };
        add("event17", "13:81", "input42");
        add("js0", "13:0", "input42");
        add("event3", "13:67", "input5");
        add("mouse0", "13:32", "input5");
        add("event9", "13:73", "input9");
        fs::create_dir_all(class.join("input42")).unwrap();
        fs::write(
            data.join("+input:input42"),
            "E:ID_INPUT=1\nE:ID_INPUT_JOYSTICK=1\n",
        )
        .unwrap();
        fs::write(
            data.join("+input:input5"),
            "E:ID_INPUT=1\nE:ID_INPUT_KEYBOARD=1\n",
        )
        .unwrap();
        // A stale record under the minor says joystick; the device behind event3 now is the keyboard.
        fs::write(data.join("c13:67"), "E:ID_INPUT=1\nE:ID_INPUT_JOYSTICK=1\n").unwrap();
        assert_eq!(
            host_nodes(&paths),
            vec![
                (node("event17", 81, "input42"), true),
                (node("event3", 67, "input5"), false),
                // udev has not written input9's record yet.
                (node("event9", 73, "input9"), false),
                (node("js0", 0, "input42"), true),
            ]
        );
    }

    #[test]
    fn every_granted_folder_gets_each_controller_and_nothing_else() {
        let nodes = vec![
            (node("event17", 81, "input42"), true),
            (node("event3", 67, "input5"), false),
            (node("js0", 0, "input42"), true),
        ];
        let folders = BTreeMap::from([
            ("games".to_string(), Folder::new()),
            // Not granted: emptied, and never given a controller.
            (
                "work".to_string(),
                Folder::from([("event17".to_string(), Some(81))]),
            ),
        ]);
        let plan = plan(&nodes, &slugs(&["games", "lab"]), &folders, &Made::new());
        assert_eq!(
            plan.remove,
            vec![("work".to_string(), "event17".to_string())]
        );
        assert_eq!(
            plan.make,
            vec![
                ("games".to_string(), node("event17", 81, "input42")),
                ("games".to_string(), node("js0", 0, "input42")),
                ("lab".to_string(), node("event17", 81, "input42")),
                ("lab".to_string(), node("js0", 0, "input42")),
            ]
        );
    }

    #[test]
    fn a_file_stays_only_for_the_very_device_it_was_made_for() {
        let made = Made::from([(
            ("games".to_string(), "event17".to_string()),
            node("event17", 81, "input42"),
        )]);
        let folder = |minor| {
            BTreeMap::from([(
                "games".to_string(),
                Folder::from([("event17".to_string(), minor)]),
            )])
        };
        let granted = slugs(&["games"]);
        let plugged = vec![(node("event17", 81, "input42"), true)];
        assert_eq!(
            plan(&plugged, &granted, &folder(Some(81)), &made),
            Plan::default()
        );
        // Unplugged: the file goes.
        assert_eq!(
            plan(&[], &granted, &folder(Some(81)), &made).remove,
            vec![("games".to_string(), "event17".to_string())]
        );
        // The minor taken by a keyboard: goes, and nothing is made for it.
        let keyboard = vec![(node("event17", 81, "input43"), false)];
        assert_eq!(
            plan(&keyboard, &granted, &folder(Some(81)), &made),
            Plan {
                remove: vec![("games".to_string(), "event17".to_string())],
                make: vec![],
            }
        );
        // Taken by another controller: made again for that one.
        let other = vec![(node("event17", 81, "input44"), true)];
        let again = plan(&other, &granted, &folder(Some(81)), &made);
        assert_eq!(again.remove.len(), 1);
        assert_eq!(
            again.make,
            vec![("games".to_string(), node("event17", 81, "input44"))]
        );
        // A file whose number is not the device's, or that is no device file, or that the service does not remember
        // making (its first look after a start), is made again.
        for (minor, made) in [
            (Some(80), made.clone()),
            (None, made.clone()),
            (Some(81), Made::new()),
        ] {
            let again = plan(&plugged, &granted, &folder(minor), &made);
            assert_eq!(again.remove.len(), 1, "{minor:?}");
            assert_eq!(again.make.len(), 1, "{minor:?}");
        }
    }

    #[test]
    fn only_a_running_unprivileged_container_given_the_rule_is_swept() {
        let inspect = |rules: Value, privileged: bool, pid: u64| json!({"HostConfig": {"DeviceCgroupRules": rules, "Privileged": privileged}, "State": {"Pid": pid}});
        assert_eq!(
            handed_pid(&inspect(json!(["c 13:* rw"]), false, 4242)),
            Some(4242)
        );
        assert_eq!(handed_pid(&inspect(json!(["c 13:* rw"]), true, 4242)), None);
        assert_eq!(
            handed_pid(&inspect(json!(["c 189:* rwm"]), false, 4242)),
            None
        );
        assert_eq!(handed_pid(&inspect(json!(null), false, 4242)), None);
        assert_eq!(handed_pid(&inspect(json!(["c 13:* rw"]), false, 0)), None);
        assert_eq!(
            unified_cgroup("0::/system.slice/docker-abc.scope\n"),
            Some("/system.slice/docker-abc.scope")
        );
        assert_eq!(
            unified_cgroup("0::/\n"),
            None,
            "never every process on the machine"
        );
        assert_eq!(unified_cgroup("12:devices:/docker/abc\n"), None);
    }

    #[test]
    fn a_held_file_is_kept_only_by_a_granted_sandbox_on_a_device_that_is_a_controller_now() {
        let nodes = vec![
            (node("event17", 81, "input42"), true),
            (node("event3", 67, "input5"), false),
        ];
        assert!(keeps(81, true, &nodes));
        assert!(!keeps(81, false, &nodes), "withdrawn");
        assert!(!keeps(67, true, &nodes), "a keyboard");
        assert!(!keeps(90, true, &nodes), "nothing holds that minor now");
    }

    #[test]
    fn the_cgroup_rule_the_run_line_gives_is_the_one_the_sweep_reads() {
        assert_eq!(
            format!("--device-cgroup-rule={CGROUP_RULE}"),
            "--device-cgroup-rule=c 13:* rw"
        );
        // _IOW('E', 0x91, int): direction write, size 4, type 'E', number 0x91.
        assert_eq!(
            EVIOCREVOKE,
            (1 << 30) | (4 << 16) | (u32::from(b'E') << 8) | 0x91
        );
    }

    #[test]
    fn folders_list_each_slug_folder_and_what_is_in_it() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join("games")).unwrap();
        fs::write(dir.path().join("games/stray"), "").unwrap();
        fs::create_dir_all(dir.path().join("not a slug")).unwrap();
        fs::write(dir.path().join("loose-file"), "").unwrap();
        assert_eq!(
            folders(dir.path()),
            BTreeMap::from([(
                "games".to_string(),
                Folder::from([("stray".to_string(), None)])
            )])
        );
    }
}
