use std::collections::BTreeSet;
use std::fs::File;
use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::Duration;

use serde_json::{json, Value};

use super::Paths;
use crate::sandbox::listing::{self, Seen};
use crate::util::{bail, Result};

pub mod gpu_memory;
mod mirror;

pub use mirror::{serve, CGROUP_RULE};

/* THE DEVICES THE OWNER HANDS A SANDBOX (2026-12-07). Two powers beside leave to draw (screen.rs), each the owner's own
switch, kept in devices-allowed.json (`{"controllers": [slug…], "kvm": [slug…]}`) and read by the run policy
(policy.rs `device_line`) when a sandbox's container is created, so either reaches a running sandbox at its next
recreate, as the render nodes do:

- GAME CONTROLLERS: the gamepads and joysticks plugged in, and nothing else on the input bus. A keyboard's or a mouse's
  device file read from a sandbox is a keylogger on the owner's session, and a sandbox that could create a virtual
  input device (/dev/uinput) could type into it, so neither is ever given. The run line lets the container open input
  devices (`--device-cgroup-rule=c 13:* rw`), takes away its power to make device files itself (`--cap-drop=MKNOD`),
  and mounts a folder of its own at /dev/input read-only. The controller service (`ic os devices serve`, root, which
  the base runs; mirror.rs) puts into that folder a copy of each controller's device file, made with mknod, and nothing
  else; plugged out, it is gone. The folder has to be on a tmpfs of its own, since /run is mounted nodev and a device
  file there opens nothing, whose files carry container_file_t:s0, the label a container may open.

  The cgroup rule opens every input device to the container, so what keeps a keyboard out is that no file for it can
  reach the sandbox. Every sandbox holds CAP_SYS_ADMIN for its own mounts, and Docker's seccomp lets it mount with it:
  without SELinux it could mount the kernel's devtmpfs and open the keyboard's file there. SELinux keeps a container
  from that mount and from opening a host device file (event_device_t), so the grant takes effect only while SELinux
  enforces, Docker labels its containers, and container-selinux's `container_use_devices` boolean is off
  ([`controllers_blocker`]); elsewhere the run line gets none of it and says why. The kernel of `_hosts/os` has no
  SELinux yet, so there that is what `ic os devices status` answers.

  The same grant hands the sandbox /dev/ntsync (`--device=/dev/ntsync`), the kernel's NT synchronization objects that
  Wine 11 uses whenever it can open them: without them every wait on a Windows event, mutex or semaphore is a round
  trip to wineserver, since plain Wine has no esync or fsync. A sandbox that may draw has it already, with the GPU
  (policy.rs); this is for one that may not, or a machine with no screen. It needs none of the controllers' confinement:
  an open of it makes sync objects of its own and reaches nothing else, which is why the kernel makes it 0666. So a
  sandbox granted controllers gets it even where SELinux keeps the controllers back, and none where the machine has no
  /dev/ntsync (the base loads the module at every start).

- HARDWARE VIRTUALIZATION: /dev/kvm (`--device=/dev/kvm`), for whole virtual machines at full speed without the Docker
  capability. Not /dev/net/tun: QEMU's user-mode network (slirp or passt) gives a guest the sandbox's own network
  without it, and a tap device would also need CAP_NET_ADMIN, which an image asks for with its own runtime directive
  where it wants one. What it costs is the kernel's KVM code, which a sandbox's programs then reach directly.

No sandbox is made privileged under runc any more (policy.rs); one made before that already sees every host device, so
neither grant adds anything there, and one in a Kata microVM reaches neither; the run line says so rather than pretending. Only the owner grants:
no device tool asks for either, the machine agent refuses the verb, and a command marked as an agent's is refused here
([`set`]). Withdrawing controllers empties the folder at once and revokes what the sandbox still holds open
(mirror.rs); withdrawing KVM, and /dev/ntsync with controllers, waits for the next recreate, since the container keeps
its device node until then. */

const GRANTS: &str = "/var/lib/intentic-os/devices-allowed.json";

fn grants_file(paths: &Paths) -> PathBuf {
    paths.at(GRANTS)
}

/// The tmpfs the controller service fills, one folder per sandbox.
pub fn input_root(paths: &Paths) -> PathBuf {
    paths.at("/run/intentic/input")
}

/// The folder a sandbox's /dev/input is. A slug can never name one outside the tmpfs. Pure.
pub fn input_directory(paths: &Paths, slug: &str) -> Result<PathBuf> {
    if !crate::sandbox::is_slug(slug) {
        bail!("{slug:?} is not a sandbox slug; no controller folder is named for it.");
    }
    Ok(input_root(paths).join(slug))
}

/// The controller service's lock, held while it runs.
fn serve_lock(paths: &Paths) -> PathBuf {
    paths.at("/run/intentic-os/devices-serve.lock")
}

/// The owner's word on devices, as devices-allowed.json keeps it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Grants {
    /// The sandboxes that may read game controllers.
    pub controllers: BTreeSet<String>,
    /// The sandboxes that may use the processor's hardware virtualization.
    pub kvm: BTreeSet<String>,
}

/// None until the owner says so; a file that cannot be read grants nothing, and neither does a slug that is not one. Pure.
fn grants_in(text: Option<Value>) -> Grants {
    let slugs = |key: &str| -> BTreeSet<String> {
        text.as_ref()
            .and_then(|grants| grants[key].as_array())
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .filter(|slug| crate::sandbox::is_slug(slug))
            .map(str::to_string)
            .collect()
    };
    Grants {
        controllers: slugs("controllers"),
        kvm: slugs("kvm"),
    }
}

/// What devices-allowed.json holds for `grants`. Pure.
fn grants_text(grants: &Grants) -> String {
    format!(
        "{}\n",
        json!({ "controllers": grants.controllers, "kvm": grants.kvm })
    )
}

pub fn grants(paths: &Paths) -> Grants {
    grants_in(super::read_json(&grants_file(paths)))
}

/// One of the two powers.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Power {
    Controllers,
    Kvm,
}

/// The grants after turning `powers` on or off for `slug`. Pure.
fn granted(mut grants: Grants, slug: &str, powers: &[Power], on: bool) -> Grants {
    for power in powers {
        let set = match power {
            Power::Controllers => &mut grants.controllers,
            Power::Kvm => &mut grants.kvm,
        };
        if on {
            set.insert(slug.to_string());
        } else {
            set.remove(slug);
        }
    }
    grants
}

/* WHETHER THIS MACHINE CAN GIVE EACH POWER NOW. */

/// The machine has no /dev/kvm (the contract's golden says it too).
pub const NO_KVM: &str = "This computer offers no hardware virtualization (there is no /dev/kvm): it is switched off in the firmware settings, or the processor has none.";
/// The controller service holds no lock (the contract's golden says it too).
pub const NOT_SERVING: &str = "The game controller service is not running.";
/// The machine has no /dev/ntsync (the contract's golden says it too).
pub const NO_NTSYNC: &str = "This computer has no /dev/ntsync (its kernel's ntsync module is not loaded), so Windows programs in Wine synchronize through wineserver, more slowly.";

/// The group of the character device at `device`, when the machine has one there.
fn device_group(paths: &Paths, device: &str) -> Option<u32> {
    use std::os::unix::fs::{FileTypeExt, MetadataExt};
    let metadata = std::fs::metadata(paths.at(device)).ok()?;
    metadata
        .file_type()
        .is_char_device()
        .then(|| metadata.gid())
}

/// /dev/kvm's group, when the machine has it as a character device.
pub fn kvm_group(paths: &Paths) -> Option<u32> {
    device_group(paths, "/dev/kvm")
}

/// The kernel's NT synchronization objects.
pub const NTSYNC: &str = "/dev/ntsync";

/// /dev/ntsync's group, when the machine has it as a character device (root's: the kernel makes it 0666).
pub fn ntsync_group(paths: &Paths) -> Option<u32> {
    device_group(paths, NTSYNC)
}

/// Whether the mount at `point`, as /proc/self/mountinfo lists the mounts (the last one there is the one on top), is a
/// tmpfs that lets a device file open: not mounted `nodev`. Pure.
fn opens_devices(mountinfo: &str, point: &str) -> bool {
    mountinfo
        .lines()
        .rev()
        .find_map(|line| {
            let (mount, filesystem) = line.split_once(" - ")?;
            let fields: Vec<&str> = mount.split(' ').collect();
            let options = fields.get(5)?;
            (fields.get(4)? == &point).then(|| {
                filesystem.split(' ').next() == Some("tmpfs")
                    && !options.split(',').any(|option| option == "nodev")
            })
        })
        .unwrap_or(false)
}

/// Whether `docker info --format '{{json .SecurityOptions}}'` says dockerd labels its containers for SELinux. Pure.
fn labels_containers(security_options: &str) -> bool {
    serde_json::from_str::<Value>(security_options.trim())
        .ok()
        .and_then(|options| {
            options.as_array().map(|options| {
                options.iter().filter_map(Value::as_str).any(|option| {
                    option
                        .split(',')
                        .next()
                        .is_some_and(|name| name == "name=selinux")
                })
            })
        })
        .unwrap_or(false)
}

/// What the machine says that decides whether a sandbox may be handed game controllers.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Confinement {
    /// /sys/fs/selinux/enforce, when there is one.
    pub enforce: Option<String>,
    /// /sys/fs/selinux/booleans/container_use_devices, when there is one ("0 0": current, then pending).
    pub use_devices: Option<String>,
    /// Whether dockerd labels its containers.
    pub labels: bool,
    /// Whether the controllers' tmpfs is mounted where it lets device files open.
    pub mounted: bool,
}

/// Why no sandbox may be handed game controllers on this machine, or None when one may. The order is the order to fix
/// them in. Pure.
pub fn controllers_blocker(machine: &Confinement) -> Option<String> {
    if machine.enforce.as_deref().map(str::trim) != Some("1") {
        return Some("SELinux is not enforcing on this computer, and it is what keeps a sandbox from opening the keyboard instead".into());
    }
    if !machine.labels {
        return Some("Docker does not label its containers for SELinux here (it runs without --selinux-enabled), so SELinux cannot keep a sandbox from the keyboard".into());
    }
    if machine
        .use_devices
        .as_deref()
        .is_some_and(|value| value.trim_start().starts_with('1'))
    {
        return Some("SELinux's container_use_devices switch is on, which lets every container open every device on this computer".into());
    }
    if !machine.mounted {
        return Some("the controllers' folder (/run/intentic/input) is no tmpfs of its own in which a device file opens".into());
    }
    None
}

/// How long dockerd may take to describe itself.
const DOCKER_LIMIT: Duration = Duration::from_secs(10);

/// Whether dockerd labels its containers; false on any failure, and asked once per run.
fn docker_labels_containers() -> bool {
    static ASKED: OnceLock<bool> = OnceLock::new();
    *ASKED.get_or_init(|| {
        crate::docker::capture_bounded(
            &["info", "--format", "{{json .SecurityOptions}}"],
            DOCKER_LIMIT,
        )
        .ok()
        .filter(|ran| !ran.timed_out && ran.code == Some(0))
        .is_some_and(|ran| labels_containers(&ran.stdout))
    })
}

/// This machine as [`Confinement`] reads it.
pub fn confinement(paths: &Paths) -> Confinement {
    let read = |path: &str| std::fs::read_to_string(paths.at(path)).ok();
    let point = input_root(paths);
    Confinement {
        enforce: read("/sys/fs/selinux/enforce"),
        use_devices: read("/sys/fs/selinux/booleans/container_use_devices"),
        labels: docker_labels_containers(),
        mounted: std::fs::read_to_string("/proc/self/mountinfo")
            .is_ok_and(|mounts| opens_devices(&mounts, &point.display().to_string())),
    }
}

/// Ok when a sandbox may be handed game controllers here; the reason it may not otherwise.
pub fn controllers_ready(paths: &Paths) -> std::result::Result<(), String> {
    controllers_blocker(&confinement(paths)).map_or(Ok(()), Err)
}

/// The lock is the service's liveness, as the screen service's is: a file left behind says nothing.
fn serving(paths: &Paths) -> bool {
    File::open(serve_lock(paths))
        .is_ok_and(|file| matches!(file.try_lock(), Err(std::fs::TryLockError::WouldBlock)))
}

/* THE VERBS. */

/// `{"available", "reason"}` for one power. Pure.
fn power(reason: Option<&str>) -> Value {
    json!({ "available": reason.is_none(), "reason": reason })
}

/// One row per sandbox on the machine: what the owner grants it. Pure.
fn rows(seen: &[Seen], grants: &Grants) -> Vec<Value> {
    seen.iter()
        .map(|sandbox| {
            json!({
                "slug": sandbox.slug,
                "controllers": grants.controllers.contains(&sandbox.slug),
                "kvm": grants.kvm.contains(&sandbox.slug),
            })
        })
        .collect()
}

/// The whole answer of `ic os devices status --json`; `ntsync` is what a sandbox granted controllers gets beside them.
/// Pure.
fn body(
    controllers: Option<&str>,
    kvm: Option<&str>,
    ntsync: Option<&str>,
    rows: Vec<Value>,
) -> Value {
    json!({
        "controllers": power(controllers),
        "kvm": power(kvm),
        "ntsync": power(ntsync),
        "sandboxes": rows,
    })
}

/// Why this machine cannot hand out controllers now: the confinement first, then the service.
fn controllers_reason(paths: &Paths) -> Option<String> {
    match controllers_ready(paths) {
        Err(why) => Some(format!("{}{}.", why[..1].to_uppercase(), &why[1..])),
        Ok(()) if !serving(paths) => Some(NOT_SERVING.to_string()),
        Ok(()) => None,
    }
}

/// `ic os devices status [--json]`: `{"controllers": {"available", "reason"}, "kvm": {…}, "ntsync": {…}, "sandboxes":
/// [{"slug", "controllers", "kvm"}]}` (the contract's IntenticOsDevicesStatusSchema), every sandbox on this machine.
pub fn status(json: bool) -> Result<()> {
    if json {
        crate::ui::send_human_to_stderr();
    }
    let paths = Paths::here();
    let seen = listing::seen()?;
    let grants = grants(&paths);
    let controllers = controllers_reason(&paths);
    let kvm = kvm_group(&paths).is_none().then_some(NO_KVM);
    let ntsync = ntsync_group(&paths).is_none().then_some(NO_NTSYNC);
    let value = body(controllers.as_deref(), kvm, ntsync, rows(&seen, &grants));
    if json {
        super::emit_json(&value);
        return Ok(());
    }
    let list = |slugs: &BTreeSet<String>| {
        if slugs.is_empty() {
            "none".to_string()
        } else {
            slugs
                .iter()
                .map(String::as_str)
                .collect::<Vec<_>>()
                .join(", ")
        }
    };
    crate::ui::note(&format!(
        "Sandboxes that may read game controllers: {}.",
        list(&grants.controllers)
    ));
    if let Some(reason) = &controllers {
        crate::ui::note(&format!(
            "Game controllers reach none of them now: {reason}"
        ));
    }
    crate::ui::note(ntsync.unwrap_or(
        "A sandbox granted them, or one that may show windows on this screen, also gets /dev/ntsync, Wine's fast synchronization for Windows programs.",
    ));
    crate::ui::note(&format!(
        "Sandboxes that may run virtual machines: {}.",
        list(&grants.kvm)
    ));
    if let Some(reason) = kvm {
        crate::ui::note(reason);
    }
    Ok(())
}

const OWNER_ONLY: &str = "Only the owner can let a sandbox read game controllers or run virtual machines: in System settings, Windows, or with this command typed at the machine. This command came from an agent, so nothing was changed; ask the owner to turn it on themselves.";

/// What this machine cannot give now, as `told` says it: None for what it can.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct Unready {
    controllers: Option<String>,
    kvm: Option<String>,
    /// What comes with controllers, said apart: a sandbox can have either without the other.
    ntsync: Option<String>,
}

/// What the owner is told after turning `powers` on or off for `slug`, given what held before. Pure.
fn told(slug: &str, before: &Grants, powers: &[Power], on: bool, unready: &Unready) -> Vec<String> {
    let mut said = Vec::new();
    for power in powers {
        let (had, name) = match power {
            Power::Controllers => (
                before.controllers.contains(slug),
                "read the game controllers plugged into this computer (gamepads and joysticks, never a keyboard or mouse) and use Wine's fast synchronization (/dev/ntsync)",
            ),
            Power::Kvm => (
                before.kvm.contains(slug),
                "run virtual machines with this computer's hardware virtualization",
            ),
        };
        said.push(match (on, had, power) {
            (true, true, _) => format!("{slug} already may {name}."),
            (true, false, _) => format!("{slug} may {name}. It gets that the next time it is created (ic sandbox update {slug})."),
            (false, false, _) => format!("{slug} may not {name}."),
            (false, true, Power::Controllers) => format!("{slug} may no longer read game controllers; those it has are taken away within seconds. The /dev/ntsync that came with them stays until it is next created (ic sandbox update {slug})."),
            (false, true, Power::Kvm) => format!("{slug} may no longer run virtual machines. It keeps hardware virtualization, and any virtual machine it runs, until it is next created (ic sandbox update {slug})."),
        });
        let missing = match power {
            Power::Controllers => &unready.controllers,
            Power::Kvm => &unready.kvm,
        };
        if let (true, Some(why)) = (on, missing) {
            said.push(format!("Not on this computer yet: {why}"));
        }
        if let (true, Power::Controllers, Some(why)) = (on, power, &unready.ntsync) {
            said.push(why.clone());
        }
    }
    said
}

/// `ic os devices allow|deny <slug> [--controllers] [--kvm]`: the owner's word on what a sandbox may reach. Read by the
/// run line at the sandbox's next recreate; the controller service takes a change of controllers up within seconds.
pub fn set(slug: &str, powers: &[Power], on: bool) -> Result<()> {
    if !crate::sandbox::is_slug(slug) {
        bail!("{slug:?} is not a sandbox slug.");
    }
    if on && super::screen::from_an_agent() {
        bail!("{OWNER_ONLY}");
    }
    let paths = Paths::here();
    // Taking a grant away needs no sandbox there: one removed since leaves its grant behind.
    if on && !listing::seen()?.iter().any(|sandbox| sandbox.slug == slug) {
        bail!("There is no sandbox called {slug} on this computer.");
    }
    let before = grants(&paths);
    let after = granted(before.clone(), slug, powers, on);
    if after != before {
        super::write_atomic(&grants_file(&paths), grants_text(&after).as_bytes())?;
    }
    let unready = if on {
        Unready {
            controllers: powers
                .contains(&Power::Controllers)
                .then(|| controllers_reason(&paths))
                .flatten(),
            kvm: (powers.contains(&Power::Kvm) && kvm_group(&paths).is_none())
                .then(|| NO_KVM.to_string()),
            ntsync: (powers.contains(&Power::Controllers) && ntsync_group(&paths).is_none())
                .then(|| NO_NTSYNC.to_string()),
        }
    } else {
        Unready::default()
    };
    let mut said = told(slug, &before, powers, on, &unready).into_iter();
    if let Some(verdict) = said.next() {
        crate::ui::done(&verdict);
    }
    for more in said {
        crate::ui::note(&more);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    fn slugs(names: &[&str]) -> BTreeSet<String> {
        names.iter().map(|name| name.to_string()).collect()
    }

    fn grant(controllers: &[&str], kvm: &[&str]) -> Grants {
        Grants {
            controllers: slugs(controllers),
            kvm: slugs(kvm),
        }
    }

    fn golden() -> Value {
        serde_json::from_str(include_str!(
            "../../../../_shared/sandbox-contract/golden/intentic-os.json"
        ))
        .expect("the golden file is JSON")
    }

    #[test]
    fn nothing_is_granted_until_the_owner_says_and_a_file_that_cannot_be_read_grants_nothing() {
        assert_eq!(grants_in(None), Grants::default());
        assert_eq!(grants_in(Some(json!("broken"))), Grants::default());
        assert_eq!(
            grants_in(Some(json!({"controllers": "games", "kvm": 3}))),
            Grants::default()
        );
        assert_eq!(
            grants_in(Some(
                json!({"controllers": ["games", "../escape", 7], "kvm": ["winvm", "a/b"]})
            )),
            grant(&["games"], &["winvm"])
        );
    }

    #[test]
    fn the_file_written_reads_back() {
        let grants = grant(&["games", "lab"], &["winvm"]);
        let text = grants_text(&grants);
        assert_eq!(
            text,
            "{\"controllers\":[\"games\",\"lab\"],\"kvm\":[\"winvm\"]}\n"
        );
        assert_eq!(
            grants_in(Some(serde_json::from_str(&text).unwrap())),
            grants
        );
    }

    #[test]
    fn allow_and_deny_change_only_their_own_sandbox_and_power() {
        let start = grant(&["games"], &["winvm"]);
        assert_eq!(
            granted(start.clone(), "lab", &[Power::Controllers], true),
            grant(&["games", "lab"], &["winvm"])
        );
        assert_eq!(
            granted(start.clone(), "games", &[Power::Kvm], true),
            grant(&["games"], &["games", "winvm"])
        );
        assert_eq!(
            granted(
                start.clone(),
                "winvm",
                &[Power::Controllers, Power::Kvm],
                false
            ),
            grant(&["games"], &[])
        );
        assert_eq!(
            granted(start.clone(), "games", &[Power::Controllers], true),
            start
        );
    }

    #[test]
    fn a_device_folder_is_per_sandbox_and_never_traverses() {
        let paths = Paths::under(Path::new("/tmp/os"));
        assert_eq!(
            input_directory(&paths, "games").unwrap(),
            Path::new("/tmp/os/run/intentic/input/games")
        );
        for slug in ["../games", "/games", "games/other", "", "a..b"] {
            assert!(input_directory(&paths, slug).is_err(), "{slug}");
        }
    }

    #[test]
    fn only_a_command_marked_as_an_agents_is_refused_and_the_owner_is_told_where() {
        assert!(OWNER_ONLY.contains("System settings, Windows"));
        assert!(OWNER_ONLY.contains("came from an agent"));
    }

    #[test]
    fn the_owner_is_told_when_a_grant_arrives_and_when_one_cannot() {
        let none = Grants::default();
        let said = told(
            "games",
            &none,
            &[Power::Controllers],
            true,
            &Unready::default(),
        );
        assert_eq!(said.len(), 1);
        assert!(said[0].contains("never a keyboard or mouse"));
        assert!(said[0].contains("next time it is created (ic sandbox update games)"));
        let unready = Unready {
            kvm: Some(NO_KVM.into()),
            ..Unready::default()
        };
        let said = told("winvm", &none, &[Power::Kvm], true, &unready);
        assert_eq!(said[1], format!("Not on this computer yet: {NO_KVM}"));
        // Controllers come with /dev/ntsync, and a machine without it says so apart from the controllers' own state.
        let said = told(
            "games",
            &none,
            &[Power::Controllers],
            true,
            &Unready::default(),
        );
        assert!(said[0].contains("/dev/ntsync"), "{said:?}");
        let bare = Unready {
            ntsync: Some(NO_NTSYNC.into()),
            ..Unready::default()
        };
        assert_eq!(
            told("games", &none, &[Power::Controllers], true, &bare)[1..],
            [NO_NTSYNC.to_string()]
        );
        assert_eq!(told("winvm", &none, &[Power::Kvm], true, &bare).len(), 1);
        // Withdrawn: controllers go at once, KVM at the next recreate.
        let both = grant(&["games"], &["games"]);
        let said = told(
            "games",
            &both,
            &[Power::Controllers, Power::Kvm],
            false,
            &unready,
        );
        assert!(said[0].contains("taken away within seconds"));
        assert!(said[0].contains(
            "The /dev/ntsync that came with them stays until it is next created (ic sandbox update games)"
        ));
        assert!(said[1].contains("until it is next created"));
        assert_eq!(said.len(), 2);
        assert_eq!(
            told("games", &both, &[Power::Kvm], true, &Unready::default()),
            vec!["games already may run virtual machines with this computer's hardware virtualization."]
        );
    }

    #[test]
    fn controllers_need_selinux_enforcing_labelled_containers_no_device_switch_and_the_tmpfs() {
        let ready = Confinement {
            enforce: Some("1".into()),
            use_devices: Some("0 0\n".into()),
            labels: true,
            mounted: true,
        };
        assert_eq!(controllers_blocker(&ready), None);
        // A machine without container-selinux's boolean has nothing turned on.
        assert_eq!(
            controllers_blocker(&Confinement {
                use_devices: None,
                ..ready.clone()
            }),
            None
        );
        for (machine, says) in [
            (
                Confinement {
                    enforce: Some("0".into()),
                    ..ready.clone()
                },
                "SELinux is not enforcing",
            ),
            (
                Confinement {
                    enforce: None,
                    ..ready.clone()
                },
                "SELinux is not enforcing",
            ),
            (
                Confinement {
                    labels: false,
                    ..ready.clone()
                },
                "--selinux-enabled",
            ),
            (
                Confinement {
                    use_devices: Some("1 1".into()),
                    ..ready.clone()
                },
                "container_use_devices",
            ),
            (
                Confinement {
                    mounted: false,
                    ..ready.clone()
                },
                "no tmpfs of its own",
            ),
        ] {
            let why = controllers_blocker(&machine).expect("blocked");
            assert!(why.contains(says), "{why}");
        }
    }

    #[test]
    fn the_controllers_folder_must_be_a_tmpfs_on_top_that_is_not_nodev() {
        let ours = "30 25 0:27 / /run rw,nosuid,nodev shared:5 - tmpfs tmpfs rw,mode=755\n\
                    90 30 0:51 / /run/intentic/input rw,nosuid,noexec,relatime shared:40 - tmpfs intentic-input rw,context=\"system_u:object_r:container_file_t:s0\",size=1024k,mode=700\n";
        assert!(opens_devices(ours, "/run/intentic/input"));
        // Not mounted: the folder is /run's, which is nodev.
        assert!(!opens_devices(
            "30 25 0:27 / /run rw,nosuid,nodev shared:5 - tmpfs tmpfs rw\n",
            "/run/intentic/input"
        ));
        // Mounted nodev, or something other than a tmpfs, or covered by a later nodev mount: no.
        assert!(!opens_devices(
            "90 30 0:51 / /run/intentic/input rw,nosuid,nodev - tmpfs x rw\n",
            "/run/intentic/input"
        ));
        assert!(!opens_devices(
            "90 30 8:1 / /run/intentic/input rw - xfs /dev/sda1 rw\n",
            "/run/intentic/input"
        ));
        let covered = format!("{ours}91 90 0:52 / /run/intentic/input rw,nodev - tmpfs y rw\n");
        assert!(!opens_devices(&covered, "/run/intentic/input"));
        assert!(!opens_devices("garbage\n", "/run/intentic/input"));
    }

    #[test]
    fn docker_labels_its_containers_only_when_it_says_selinux() {
        assert!(labels_containers(
            r#"["name=seccomp,profile=builtin","name=selinux","name=cgroupns"]"#
        ));
        assert!(!labels_containers(
            r#"["name=seccomp,profile=builtin","name=cgroupns"]"#
        ));
        assert!(!labels_containers(r#"["name=selinuxish"]"#));
        assert!(!labels_containers("not json"));
    }

    #[test]
    fn every_sandbox_is_listed_with_its_grants_as_the_contract_has_it() {
        let seen = |slug: &str| Seen {
            slug: slug.into(),
            container: crate::sandbox::container_of(slug),
            running: true,
        };
        let value = body(
            None,
            None,
            None,
            rows(
                &[seen("games"), seen("lab"), seen("winvm")],
                &grant(&["games", "gone"], &["winvm"]),
            ),
        );
        let examples = golden()["devicesStatus"].as_array().unwrap().clone();
        assert!(examples.contains(&value), "{value}");
        assert!(examples.contains(&body(
            Some(NOT_SERVING),
            Some(NO_KVM),
            Some(NO_NTSYNC),
            Vec::new()
        )));
    }

    #[test]
    fn kvm_and_ntsync_are_read_only_from_a_character_device() {
        for (name, group) in [
            ("kvm", kvm_group as fn(&Paths) -> Option<u32>),
            ("ntsync", ntsync_group),
        ] {
            let dir = tempfile::tempdir().unwrap();
            let paths = Paths::under(dir.path());
            let device = dir.path().join("dev").join(name);
            assert_eq!(group(&paths), None, "{name}");
            std::fs::create_dir_all(dir.path().join("dev")).unwrap();
            std::fs::write(&device, "not a device").unwrap();
            assert_eq!(group(&paths), None, "{name}");
            std::fs::remove_file(&device).unwrap();
            std::os::unix::fs::symlink("/dev/null", &device).unwrap();
            assert!(group(&paths).is_some(), "{name}");
        }
    }
}
