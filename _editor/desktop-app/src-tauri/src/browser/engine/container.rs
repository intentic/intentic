//! THE ENGINE IN A CONTAINER OF ITS OWN, on Intentic OS (2026-12-27). There the browser is the screen, and it ran in the
//! person's own account: whoever took Chromium over had their files, every other program's keys, and Docker, which is the
//! whole computer. Now bubblewrap starts it, and it sees the system's programs, its own profile, and one folder of the
//! session, [`INSIDE`]:
//!
//! - a Wayland socket that shows it its own windows and no other (door.rs);
//! - the sound server at an address of its own (the image's pipewire-pulse.conf.d);
//! - the session's bus through a proxy, for sharing the screen and for notifications ([`CALLS`]);
//! - the name servers and the time zone, which change while it runs, from [`LIVE`].
//!
//! No Docker, no sway, no other program's process or memory, and of the home nothing else: what it fetches the app puts
//! among the downloads (fetches.rs), and what a page is given the app puts where it reads it (picks.rs). The network is the
//! computer's: a tab on a file of this computer reads it from the app over the loopback (local/lent.rs).
//!
//! What it says is a stranger's word from then on: a file that is not among the downloads is lent to a tab only once the
//! person said so on a card the app draws itself ([`lets`]).
//!
//! It is the kernel's namespaces and not another account: the process still has the person's number and groups, and what
//! keeps them from being used is that nothing they open is there.
//!
//! Elsewhere the engine starts as any program of the person's does, as every browser there.

use super::super::Browser;
use super::door;
pub use super::door::ENGINE;
use super::openh264::LIBRARY;
use super::supply::Supply;
use crate::windows::ask_card::{self, Asks};
use std::ffi::OsString;
use std::io::{self, Read};
use std::os::fd::OwnedFd;
use std::os::unix::fs::DirBuilderExt;
use std::os::unix::net::UnixStream;
use std::os::unix::process::CommandExt as _;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::Duration;
use tauri::{AppHandle, Manager};

/// The folder of the session that is the container's, in the runtime's: the image's session makes it, for the sound server.
const SESSION: &str = "intentic-browser";
/// Where the container has it.
const INSIDE: &str = "/run/session";

/// What the system keeps of the name servers and the time zone, each a file replaced whole (`_hosts/os/base/net`).
const LIVE: &str = "/run/os/live";

/// The part of the session the browser is counted in: writing to it moves who writes.
const PART: &std::ffi::CStr = c"/sys/fs/cgroup/os/session/browser/cgroup.procs";

/// Where every program looks for them.
const DRIVERS: &str = "/run/opengl-driver";

/// What of the app's surroundings the engine has too. Whatever else is there may be nobody's business but the app's.
const KEPT: [&str; 16] = [
    "PATH",
    "LANG",
    "LANGUAGE",
    "TZ",
    "FONTCONFIG_FILE",
    "ALSA_CONFIG_UCM2",
    "XKB_CONFIG_ROOT",
    "XDG_DATA_DIRS",
    "XDG_SESSION_TYPE",
    "XDG_CURRENT_DESKTOP",
    "GDK_PIXBUF_MODULE_FILE",
    "GIO_EXTRA_MODULES",
    "LIBVA_DRIVER_NAME",
    "LIBVA_DRIVERS_PATH",
    // Which of two graphics cards the session's programs leave alone (the image's `keep`).
    "__EGL_VENDOR_LIBRARY_FILENAMES",
    "VK_LOADER_DRIVERS_DISABLE",
];
const KEPT_BEGINNING: [&str; 3] = ["LC_", "XCURSOR_", "GSETTINGS_"];

/// What the engine may ask of the session's bus: the screen shared as the person picks it, the light the session is in, and
/// notifications. The portal could also take a picture of the screen, or open a file, and is asked for neither.
const CALLS: [&str; 8] = [
    "--talk=org.freedesktop.Notifications",
    "--call=org.freedesktop.portal.Desktop=org.freedesktop.portal.ScreenCast.*@/org/freedesktop/portal/desktop",
    "--call=org.freedesktop.portal.Desktop=org.freedesktop.portal.Settings.*@/org/freedesktop/portal/desktop",
    "--call=org.freedesktop.portal.Desktop=org.freedesktop.DBus.Properties.*@/org/freedesktop/portal/desktop",
    "--call=org.freedesktop.portal.Desktop=org.freedesktop.portal.Session.*@/org/freedesktop/portal/desktop/session/*",
    "--call=org.freedesktop.portal.Desktop=org.freedesktop.portal.Request.*@/org/freedesktop/portal/desktop/request/*",
    "--broadcast=org.freedesktop.portal.Desktop=org.freedesktop.portal.*@/org/freedesktop/portal/desktop",
    "--broadcast=org.freedesktop.portal.Desktop=org.freedesktop.portal.*@/org/freedesktop/portal/desktop/*",
];

/// How long the bus's proxy may take to be there.
const READY_WITHIN: Duration = Duration::from_secs(5);

/// Whether the engine runs in one, and its word is a stranger's.
pub fn is_wanted() -> bool {
    crate::machine::kiosk() && crate::machine::is_intentic_os()
}

/// What is the engine's own of this computer.
struct Rooms {
    home: PathBuf,
    /// Its folder of the session.
    session: PathBuf,
    /// The folders it writes: the profile, and what it fetches.
    writes: Vec<PathBuf>,
    /// What it reads and does not write: what the person picked for a page, the engine itself, and Cisco's decoder.
    reads: Vec<PathBuf>,
    /// Where it leaves what lasts a moment, by the same name in there as out here: a notification's pictures are named to
    /// who draws it, by their files.
    scratch: PathBuf,
    runtime: PathBuf,
    /// Where this computer's graphics drivers are, which the system says as it starts.
    drivers: PathBuf,
}

/// Goes with the container.
pub struct Held {
    _door: OwnedFd,
    /// The proxy of the bus ends as this closes.
    _bus: UnixStream,
    proxy: Child,
}

impl Drop for Held {
    fn drop(&mut self) {
        let _ = self.proxy.kill();
        let _ = self.proxy.wait();
    }
}

/// `supply`'s program in a container, with the file it plays H.264 with, still to be told its arguments.
pub fn around(
    app: &AppHandle,
    supply: &Supply,
    libraries: OsString,
    ciscos: Option<&Path>,
) -> io::Result<(Command, Held)> {
    let mut rooms = rooms(app, supply)?;
    rooms.reads.extend(ciscos.map(Path::to_path_buf));
    let door = door::open(&rooms.session.join("wayland-0"))?;
    let (proxy, bus) = bus(&rooms.session.join("bus"))?;
    let held = Held {
        _door: door,
        _bus: bus,
        proxy,
    };
    let mut command = Command::new("bwrap");
    counted_apart(&mut command);
    let vars = std::env::vars_os().filter_map(|(name, value)| {
        let name = name.into_string().ok()?;
        is_kept(&name).then_some((name, value))
    });
    let vars = vars.chain(ciscos.map(|file| (LIBRARY.to_string(), file.as_os_str().to_owned())));
    command
        .env_clear()
        .envs(std::env::var_os("PATH").map(|path| ("PATH", path)))
        .args(arguments(&rooms, vars, libraries, |path| {
            Path::new(path).exists()
        }))
        .arg("--")
        .arg(&supply.program);
    Ok((command, held))
}

/// Has `command` start in the part of the session the browser is counted in, which the system made (`_hosts/os/base/init`,
/// parts.blood). An older system has none, and the browser is then counted with the app.
fn counted_apart(command: &mut Command) {
    // SAFETY: open, write and close are async-signal-safe and touch nothing of the parent's memory.
    unsafe {
        command.pre_exec(|| {
            let part = libc::open(PART.as_ptr(), libc::O_WRONLY | libc::O_CLOEXEC);
            if part >= 0 {
                // The process that writes it.
                libc::write(part, c"0".as_ptr().cast(), 1);
                libc::close(part);
            }
            Ok(())
        });
    }
}

/// Every process of that part, by the numbers the app knows them by.
pub fn processes() -> Vec<u32> {
    let said = PART
        .to_str()
        .ok()
        .and_then(|part| std::fs::read_to_string(part).ok());
    let said = said.unwrap_or_default();
    said.lines().filter_map(|line| line.parse().ok()).collect()
}

fn is_kept(name: &str) -> bool {
    KEPT.contains(&name) || KEPT_BEGINNING.iter().any(|start| name.starts_with(start))
}

fn rooms(app: &AppHandle, supply: &Supply) -> io::Result<Rooms> {
    let runtime = std::env::var_os("XDG_RUNTIME_DIR")
        .map(PathBuf::from)
        .ok_or_else(|| io::Error::other("this session has no folder of its own"))?;
    let home = app.path().home_dir().map_err(io::Error::other)?;
    let session = runtime.join(SESSION);
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&session)?;
    let (lent, fetched) = (lent(app), super::fetches::folder(app));
    // What an earlier run was lent no page has any more, and what it was fetching nobody waits for.
    app.state::<Browser>().engine.fetches().clear();
    let scratch = session.join("tmp");
    for folder in [&lent, &fetched, &scratch] {
        let _ = std::fs::remove_dir_all(folder);
        std::fs::create_dir_all(folder)?;
    }
    let reads = [
        Some(lent.as_path()),
        supply.program.parent(),
        Some(&supply.engine),
    ];
    Ok(Rooms {
        reads: reads.into_iter().flatten().map(Path::to_path_buf).collect(),
        home,
        session,
        writes: vec![super::process::home(app), fetched],
        scratch,
        runtime,
        drivers: std::fs::read_link(DRIVERS)?,
    })
}

/// Where what the person picks for a page from elsewhere is put (picks.rs).
pub fn lent(app: &AppHandle) -> PathBuf {
    app.state::<Browser>().profile.with_file_name("engine-lent")
}

/// The proxy the engine speaks to the session's bus through at `at`, once it is there.
fn bus(at: &Path) -> io::Result<(Child, UnixStream)> {
    let theirs = std::env::var_os("DBUS_SESSION_BUS_ADDRESS")
        .ok_or_else(|| io::Error::other("this session has no bus"))?;
    let (mut ours, ready) = UnixStream::pair()?;
    let mut proxy = Command::new("xdg-dbus-proxy")
        .arg("--fd=0")
        .arg(theirs)
        .arg(at)
        .arg("--filter")
        .args(CALLS)
        .stdin(Stdio::from(OwnedFd::from(ready)))
        .stdout(Stdio::null())
        .spawn()?;
    ours.set_read_timeout(Some(READY_WITHIN))?;
    if let Err(error) = ours.read_exact(&mut [0]) {
        let _ = proxy.kill();
        let _ = proxy.wait();
        return Err(io::Error::other(format!("the bus's proxy: {error}")));
    }
    Ok((proxy, ours))
}

/// What bubblewrap is told. Pure but for `is_there`.
fn arguments(
    rooms: &Rooms,
    vars: impl IntoIterator<Item = (String, OsString)>,
    libraries: OsString,
    is_there: impl Fn(&str) -> bool,
) -> Vec<OsString> {
    let mut all: Vec<OsString> = Vec::new();
    let mut say = |words: &[&dyn AsRef<std::ffi::OsStr>]| {
        all.extend(words.iter().map(|word| word.as_ref().to_owned()));
    };
    for alone in ["user", "pid", "ipc", "uts", "cgroup-try"] {
        say(&[&format!("--unshare-{alone}")]);
    }
    // Not ended with the app, which gives it time to write down what its pages keep (process.rs `end`): it ends itself as
    // their socket closes.
    say(&[&"--new-session", &"--cap-drop", &"ALL"]);

    for folder in ["/usr", "/nix"] {
        say(&[&"--ro-bind-try", &folder, &folder]);
    }
    for (to, at) in [
        ("usr/bin", "/bin"),
        ("usr/lib", "/lib"),
        ("usr/lib64", "/lib64"),
    ] {
        say(&[&"--symlink", &to, &at]);
    }
    for file in ["passwd", "group", "nsswitch.conf", "hosts", "ssl", "fonts"] {
        let file = format!("/etc/{file}");
        say(&[&"--ro-bind-try", &file, &file]);
    }
    say(&[&"--ro-bind-try", &LIVE, &LIVE]);
    for file in ["resolv.conf", "localtime"] {
        say(&[
            &"--symlink",
            &format!("{LIVE}/{file}"),
            &format!("/etc/{file}"),
        ]);
    }
    say(&[&"--symlink", &rooms.drivers, &DRIVERS]);

    say(&[&"--proc", &"/proc"]);
    // Which graphics card and which cameras there are.
    for folder in [
        "/sys/bus",
        "/sys/class",
        "/sys/dev",
        "/sys/devices",
        "/run/udev",
    ] {
        say(&[&"--ro-bind-try", &folder, &folder]);
    }
    // Whole, for a camera that is plugged in later. The system opens few of its devices to the person: the graphics cards
    // and the cameras, which are the browser's too, and these, which are not. Sound is the sound server's.
    say(&[&"--dev-bind", &"/dev", &"/dev"]);
    for folder in ["/dev/shm", "/dev/pts", "/dev/snd"] {
        if is_there(folder) {
            say(&[&"--tmpfs", &folder]);
        }
    }
    for device in ["/dev/kvm", "/dev/tty1"] {
        if is_there(device) {
            say(&[&"--ro-bind", &"/dev/null", &device]);
        }
    }

    say(&[&"--tmpfs", &"/tmp", &"--tmpfs", &rooms.home]);
    for folder in &rooms.writes {
        say(&[&"--bind", folder, folder]);
    }
    for folder in &rooms.reads {
        say(&[&"--ro-bind", folder, folder]);
    }
    say(&[&"--perms", &"0700", &"--dir", &rooms.runtime]);
    say(&[&"--ro-bind", &rooms.session, &INSIDE]);
    say(&[&"--bind", &rooms.scratch, &rooms.scratch]);

    let own = [
        ("HOME", rooms.home.as_os_str().to_owned()),
        ("XDG_RUNTIME_DIR", rooms.runtime.as_os_str().to_owned()),
        ("TMPDIR", rooms.scratch.as_os_str().to_owned()),
        ("WAYLAND_DISPLAY", format!("{INSIDE}/wayland-0").into()),
        ("PULSE_SERVER", format!("unix:{INSIDE}/pulse").into()),
        (
            "DBUS_SESSION_BUS_ADDRESS",
            format!("unix:path={INSIDE}/bus").into(),
        ),
        (super::process::LIBRARIES, libraries),
    ];
    let own = own.map(|(name, value)| (name.to_string(), value));
    for (name, value) in vars.into_iter().chain(own) {
        say(&[&"--setenv", &name, &value]);
    }
    say(&[&"--chdir", &rooms.home]);
    all
}

/// Whether what is at `path` may be shown to the engine: it is among the downloads, most of which it brought, the person let
/// it already, or they do now, on a card of the app's own. Takes as long as they do. Never on the main thread.
pub fn lets(app: &AppHandle, path: &Path) -> bool {
    if !is_wanted() {
        return true;
    }
    let Ok(path) = path.canonicalize() else {
        // Nothing is there to show, which the tab says itself.
        return true;
    };
    let is_in = |folder: &PathBuf| {
        folder
            .canonicalize()
            .is_ok_and(|folder| path.starts_with(folder))
    };
    let engine = &app.state::<Browser>().engine;
    let is_downloaded = [false, true]
        .into_iter()
        .filter_map(|private| super::super::downloads::folder(app, private))
        .any(|folder| is_in(&folder));
    if is_downloaded || engine.let_in().iter().any(is_in) {
        return true;
    }
    let is_folder = path.is_dir();
    let shown = path.to_string_lossy().into_owned();
    let yes = ask_card::ask(
        app,
        &Asks::Open {
            path: shown,
            is_folder,
        },
    );
    if yes {
        engine.let_in().push(path);
    }
    yes
}

#[cfg(test)]
mod tests {
    use super::*;

    fn told(is_there: impl Fn(&str) -> bool) -> Vec<String> {
        let rooms = Rooms {
            home: "/var/home/me".into(),
            session: "/run/user/1000/intentic-browser".into(),
            writes: vec![
                "/var/home/me/p/engine-profile".into(),
                "/var/home/me/p/engine-fetched".into(),
            ],
            reads: vec![
                "/var/home/me/p/engine-lent".into(),
                "/nix/store/engine".into(),
            ],
            scratch: "/run/user/1000/intentic-browser/tmp".into(),
            runtime: "/run/user/1000".into(),
            drivers: "/usr/lib/os/programs/gl".into(),
        };
        let vars = [("LANG".to_string(), OsString::from("pl_PL.UTF-8"))];
        arguments(&rooms, vars, "/nix/store/engine".into(), is_there)
            .into_iter()
            .map(|word| word.into_string().unwrap())
            .collect()
    }

    /// Every path of this computer the container has, by how it has it.
    fn shown(told: &[String]) -> Vec<(&str, &str)> {
        told.iter()
            .enumerate()
            .filter(|(_, word)| word.contains("bind"))
            .map(|(at, word)| (word.as_str(), told[at + 1].as_str()))
            .collect()
    }

    #[test]
    fn it_sees_the_systems_programs_its_own_folders_and_nothing_else_of_the_persons() {
        let told = told(|_| true);
        let shown = shown(&told);
        let written: Vec<&str> = shown
            .iter()
            .filter(|(how, _)| *how == "--bind")
            .map(|(_, path)| *path)
            .collect();
        assert_eq!(
            written,
            [
                "/var/home/me/p/engine-profile",
                "/var/home/me/p/engine-fetched",
                "/run/user/1000/intentic-browser/tmp"
            ]
        );
        let paths: Vec<&str> = shown.iter().map(|(_, path)| *path).collect();
        for hidden in [
            "/",
            "/etc",
            "/run",
            "/var",
            "/var/home/me",
            "/run/user/1000",
            "/run/os",
            "/run/docker.sock",
            "/var/run/docker.sock",
        ] {
            assert!(!paths.contains(&hidden), "{hidden}");
        }
        // The home is emptied before anything of it is put back.
        let at = |words: [&str; 2]| told.windows(2).position(|two| two == words).unwrap();
        assert!(at(["--tmpfs", "/var/home/me"]) < at(["--bind", "/var/home/me/p/engine-fetched"]));
        // Whoever would nest a sandbox in it, as Chromium does for its pages, can.
        assert!(!told.iter().any(|word| word == "--disable-userns"));
    }

    #[test]
    fn a_device_that_is_not_here_is_not_hidden_either() {
        let with = told(|_| true);
        let without = told(|path| path == "/dev/shm");
        for device in ["/dev/snd", "/dev/pts", "/dev/kvm"] {
            assert!(with.iter().any(|word| word == device), "{device}");
            assert!(!without.iter().any(|word| word == device), "{device}");
        }
        assert!(without.iter().any(|word| word == "/dev/shm"));
    }

    #[test]
    fn it_is_told_where_its_own_session_is_and_none_of_the_apps_secrets() {
        let told = told(|_| false);
        let var = |name: &str| {
            let at = told.windows(2).position(|two| two == ["--setenv", name])?;
            told.get(at + 2).map(String::as_str)
        };
        assert_eq!(var("WAYLAND_DISPLAY"), Some("/run/session/wayland-0"));
        assert_eq!(var("LANG"), Some("pl_PL.UTF-8"));
        // What it leaves there is under the same name to whoever is told of it.
        let scratch = "/run/user/1000/intentic-browser/tmp";
        assert_eq!(var("TMPDIR"), Some(scratch));
        assert!(told
            .windows(3)
            .any(|three| three == ["--bind", scratch, scratch]));
        assert!(is_kept("LC_TIME") && is_kept("PATH"));
        for apps in [
            "SWAYSOCK",
            "DOCKER_HOST",
            "INTENTIC_TOKEN",
            "WAYLAND_DISPLAY",
        ] {
            assert!(!is_kept(apps), "{apps}");
        }
    }

    /// The portal can take a picture of the whole screen, and answers a program that is in no container of Flatpak's at once.
    #[test]
    fn the_bus_is_asked_for_no_picture_of_the_screen_and_no_file() {
        assert!(!CALLS.contains(&"--talk=org.freedesktop.portal.Desktop"));
        for never in [
            "Screenshot",
            "RemoteDesktop",
            "FileChooser",
            "OpenURI",
            "impl.",
        ] {
            assert!(!CALLS.iter().any(|rule| rule.contains(never)), "{never}");
        }
    }
}
