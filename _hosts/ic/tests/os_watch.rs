/* `ic os watch --json` AGAINST THE BUILT BINARY, WITH EVERY EXEC LOGGED (2026-12-07). An Intentic OS machine stands in a
folder (INTENTIC_OS_ROOT), and fakes of nmcli, gdbus, wpctl and pactl on PATH answer from files this test writes; the two
monitors (`gdbus monitor`, `pactl subscribe`) print what the test writes into a FIFO each. The watch runs with
tests/idle/exec-log.c preloaded, which logs every program it or any child runs.

It holds two things. Idle: once startup has settled, the watch starts nothing at all for a while (IC_IDLE_WINDOW
seconds, 10 by default), where the shell it replaced spawned three `ic` and their nmcli and wpctl every 5 s. And events:
each change the sources announce is a line at once, a Wi-Fi strength change starts nothing (it comes inside
NetworkManager's signal), a stream starting is no line at all, and the monitors die with the watch.

Needs a C compiler to build the logger; without one it says so and passes, as Omarchy's own test skips. Linux only. */

#![cfg(target_os = "linux")]

use std::io::{BufRead, BufReader, Write};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde_json::Value;

/// How long the idle watch lasts: long enough to catch the old 5 s poll twice; IC_IDLE_WINDOW stretches it.
fn idle_window() -> Duration {
    Duration::from_secs(
        std::env::var("IC_IDLE_WINDOW")
            .ok()
            .and_then(|seconds| seconds.parse().ok())
            .unwrap_or(10),
    )
}

/// How long a change may take to become a line: in practice tens of milliseconds.
const PROMPTLY: Duration = Duration::from_secs(3);

fn shim(dir: &Path) -> Option<PathBuf> {
    let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/idle/exec-log.c");
    let built = dir.join("exec-log.so");
    let ran = Command::new("cc")
        .args(["-shared", "-fPIC", "-O2", "-o"])
        .arg(&built)
        .arg(&source)
        .arg("-ldl")
        .status()
        .ok()?;
    ran.success().then_some(built)
}

fn script(dir: &Path, name: &str, body: &str) {
    let path = dir.join(name);
    std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).expect("a fake");
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).expect("executable");
}

fn fifo(path: &Path) -> std::fs::File {
    let made = Command::new("mkfifo")
        .arg(path)
        .status()
        .expect("mkfifo runs");
    assert!(made.success());
    // Read and write: opening never blocks, and the monitor reading it never sees an end while the test holds it.
    std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(path)
        .expect("the fifo opens")
}

/// The machine: a desktop edition's release record, no battery, no update staged, no screen lock.
fn machine(root: &Path) {
    for dir in [
        "usr/lib/intentic-os",
        "sys/class/power_supply",
        "var/lib/intentic-os/screen-lock",
        "etc/intentic/sway.d",
        "run",
    ] {
        std::fs::create_dir_all(root.join(dir)).expect("a folder");
    }
    std::fs::write(
        root.join("usr/lib/intentic-os/release.json"),
        r#"{"name":"Intentic OS","edition":"desktop","version":"2026.12.7.0","channel":"stable","repository":"ghcr.io/intentic/os-desktop"}"#,
    )
    .expect("release.json");
}

/// The tools, answering from `state`: NetworkManager on Wi-Fi at 72%, the speakers at 40%.
fn tools(bin: &Path, state: &Path) {
    std::fs::write(
        state.join("devices"),
        "wlp2s0:wifi:connected:Home Fiber\nenp3s0:ethernet:unavailable:\nlo:loopback:connected (externally):lo\n",
    )
    .unwrap();
    std::fs::write(
        state.join("aps"),
        "*:Home Fiber:72:WPA2\n :Neighbour:40:WPA2\n",
    )
    .unwrap();
    std::fs::write(
        state.join("sinks"),
        "PipeWire 'pipewire-0' [1.6.9, intentic@box, cookie:1]\n └─ Clients:\n        31. WirePlumber\n\nAudio\n ├─ Devices:\n │      45. Built-in Audio\n │  \n ├─ Sinks:\n │  *   49. Built-in Audio Analog Stereo        [vol: 0.40]\n │  \n ├─ Sources:\n │  \n └─ Filters:\n\nVideo\n",
    )
    .unwrap();
    std::fs::write(state.join("volume"), "Volume: 0.40\n").unwrap();
    let state = state.display();
    script(
        bin,
        "nmcli",
        &format!(
            r#"case "$*" in
  *"device status"*) cat "{state}/devices" ;;
  *"device wifi list"*) cat "{state}/aps" ;;
  *) exit 1 ;;
esac"#
        ),
    );
    script(
        bin,
        "gdbus",
        &format!(
            r#"case "$1" in
  monitor)
    echo "Monitoring signals from all objects owned by org.freedesktop.NetworkManager"
    echo "The name org.freedesktop.NetworkManager is owned by :1.5"
    exec cat "{state}/nm.fifo" ;;
  call)
    case "$*" in
      *GetDeviceByIpIface*wlp2s0*) echo "(objectpath '/org/freedesktop/NetworkManager/Devices/3',)" ;;
      *Devices/3*ActiveAccessPoint*) echo "(<objectpath '/org/freedesktop/NetworkManager/AccessPoint/7'>,)" ;;
      *) exit 1 ;;
    esac ;;
  *) exit 1 ;;
esac"#
        ),
    );
    script(
        bin,
        "wpctl",
        &format!(
            r#"case "$1" in
  status) cat "{state}/sinks" ;;
  get-volume) cat "{state}/volume" ;;
  *) exit 1 ;;
esac"#
        ),
    );
    script(
        bin,
        "pactl",
        &format!(
            r#"[ "$1" = subscribe ] || exit 1
exec cat "{state}/pa.fifo""#
        ),
    );
}

fn exec_lines(log: &Path) -> Vec<String> {
    std::fs::read_to_string(log)
        .unwrap_or_default()
        .lines()
        .map(str::to_string)
        .collect()
}

/// The watch, and its lines as they come.
struct Watch {
    child: Child,
    lines: mpsc::Receiver<Value>,
    log: PathBuf,
}

impl Watch {
    /// The next line that `wanted` accepts, failing the test if none comes promptly.
    fn expect(&self, what: &str, wanted: impl Fn(&Value) -> bool) -> Value {
        let until = Instant::now() + PROMPTLY;
        loop {
            let left = until.saturating_duration_since(Instant::now());
            match self.lines.recv_timeout(left) {
                Ok(line) if wanted(&line) => return line,
                Ok(_) => continue,
                Err(_) => panic!("no line with {what} within {PROMPTLY:?}"),
            }
        }
    }

    /// No line at all for a moment.
    fn quiet(&self, moment: Duration) {
        if let Ok(line) = self.lines.recv_timeout(moment) {
            panic!("a line came when nothing the bar shows had changed: {line}");
        }
    }
}

impl Drop for Watch {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[test]
fn an_idle_watch_starts_nothing_and_each_change_is_a_line_at_once() {
    let dir = tempfile::tempdir().expect("tempdir");
    let Some(shim) = shim(dir.path()) else {
        eprintln!(
            "SKIP: no C compiler to build tests/idle/exec-log.c, so the idle watch is not checked"
        );
        return;
    };
    let (root, bin, state, home) = (
        dir.path().join("root"),
        dir.path().join("bin"),
        dir.path().join("state"),
        dir.path().join("home"),
    );
    for folder in [&root, &bin, &state, &home] {
        std::fs::create_dir_all(folder).unwrap();
    }
    machine(&root);
    tools(&bin, &state);
    let mut nm = fifo(&state.join("nm.fifo"));
    let mut pa = fifo(&state.join("pa.fifo"));
    let log = dir.path().join("exec.log");
    let path = format!(
        "{}:{}",
        bin.display(),
        std::env::var("PATH").unwrap_or_else(|_| "/usr/bin:/bin".into())
    );

    let mut child = Command::new(env!("CARGO_BIN_EXE_ic"))
        .args(["os", "watch", "--json"])
        .env("INTENTIC_OS_ROOT", &root)
        .env("INTENTIC_HOME", &home)
        .env("PATH", path)
        .env("LD_PRELOAD", &shim)
        .env("INTENTIC_EXEC_LOG", &log)
        .env_remove("INTENTIC_UI")
        .env_remove("INTENTIC_PLAIN")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .expect("ic os watch starts");
    let out = child.stdout.take().expect("stdout");
    let (tx, lines) = mpsc::channel();
    std::thread::spawn(move || {
        for line in BufReader::new(out).lines().map_while(Result::ok) {
            let parsed = serde_json::from_str(&line)
                .unwrap_or_else(|err| panic!("a line that is not JSON ({err}): {line}"));
            if tx.send(parsed).is_err() {
                return;
            }
        }
    });
    let watch = Watch {
        child,
        lines,
        log: log.clone(),
    };

    // The whole state as it starts.
    let first = watch.expect("the first state", |_| true);
    assert_eq!(
        first["network"],
        serde_json::json!({"connected": true, "kind": "wifi", "name": "Home Fiber", "signal": 72})
    );
    assert_eq!(
        first["sound"],
        serde_json::json!({"volume": 40, "muted": false, "output": "Built-in Audio Analog Stereo"})
    );
    assert_eq!(
        first["power"],
        serde_json::json!({"battery": false, "percent": null, "charging": null})
    );
    assert_eq!(first["updateStaged"], false);
    assert_eq!(
        first["lock"],
        serde_json::json!({"enabled": false, "idleMinutes": 5})
    );

    // Startup settles: the first reads, and the second once each monitor stands, then nothing for a second and a half.
    let started = Instant::now();
    let mut seen = exec_lines(&watch.log).len();
    let mut quiet_since = Instant::now();
    while quiet_since.elapsed() < Duration::from_millis(1500)
        || started.elapsed() < Duration::from_secs(2)
    {
        assert!(
            started.elapsed() < Duration::from_secs(20),
            "startup never went quiet: {:#?}",
            exec_lines(&watch.log)
        );
        std::thread::sleep(Duration::from_millis(100));
        let now = exec_lines(&watch.log).len();
        if now != seen {
            seen = now;
            quiet_since = Instant::now();
        }
    }
    assert!(
        seen > 0,
        "the exec logger recorded nothing: is the preload loading?"
    );
    let startup = exec_lines(&watch.log);
    assert!(
        startup
            .iter()
            .any(|line| line.contains("gdbus monitor --system"))
            && startup.iter().any(|line| line.contains("pactl subscribe")),
        "both monitors run: {startup:#?}"
    );

    // Idle: nothing started, no line.
    let window = idle_window();
    watch.quiet(window);
    let after = exec_lines(&watch.log);
    assert_eq!(
        after.len(),
        startup.len(),
        "an idle watch started processes in {window:?}: {:#?}",
        &after[startup.len()..]
    );

    // The access point in use hears weaker: taken from NetworkManager's signal, nothing run.
    writeln!(nm, "/org/freedesktop/NetworkManager/AccessPoint/7: org.freedesktop.DBus.Properties.PropertiesChanged ('org.freedesktop.NetworkManager.AccessPoint', {{'Strength': <byte 0x30>}}, @as [])").unwrap();
    watch.expect("the new signal", |line| line["network"]["signal"] == 48);
    assert_eq!(
        exec_lines(&watch.log).len(),
        startup.len(),
        "a strength started a process"
    );
    // Another access point in reach, a scan's bookkeeping and a stream starting are no line.
    writeln!(nm, "/org/freedesktop/NetworkManager/AccessPoint/9: org.freedesktop.DBus.Properties.PropertiesChanged ('org.freedesktop.NetworkManager.AccessPoint', {{'Strength': <byte 0x10>}}, @as [])").unwrap();
    writeln!(nm, "/org/freedesktop/NetworkManager/Devices/3: org.freedesktop.DBus.Properties.PropertiesChanged ('org.freedesktop.NetworkManager.Device.Wireless', {{'LastScan': <int64 4180223>}}, @as [])").unwrap();
    writeln!(pa, "Event 'new' on sink-input #120").unwrap();
    watch.quiet(Duration::from_millis(500));
    assert_eq!(
        exec_lines(&watch.log).len(),
        startup.len(),
        "news nobody shows started a process"
    );

    // A cable plugged in: NetworkManager says a device changed state, and the network is read again.
    std::fs::write(
        state.join("devices"),
        "wlp2s0:wifi:connected:Home Fiber\nenp3s0:ethernet:connected:Wired connection 1\n",
    )
    .unwrap();
    writeln!(nm, "/org/freedesktop/NetworkManager/Devices/4: org.freedesktop.NetworkManager.Device.StateChanged (uint32 100, uint32 70, uint32 0)").unwrap();
    watch.expect("the wire", |line| line["network"]["kind"] == "ethernet");

    // The volume turned up and muted.
    std::fs::write(state.join("volume"), "Volume: 0.55 [MUTED]\n").unwrap();
    writeln!(pa, "Event 'change' on sink #49").unwrap();
    watch.expect("the new volume", |line| {
        line["sound"]["volume"] == 55 && line["sound"]["muted"] == true
    });

    // An update staged: bootc's staging writes ostree's file, in a folder that was not there.
    std::fs::create_dir_all(root.join("run/ostree")).unwrap();
    std::fs::write(root.join("run/ostree/staged-deployment"), b"").unwrap();
    watch.expect("the staged update", |line| line["updateStaged"] == true);

    // The screen lock turned on, with its idle time: the PIN written last, as `ic os lock set-pin` does. (The settings
    // line in sway.d is how an ic before 2026-12-07 kept them; the idle-minutes file how it keeps them since.)
    std::fs::write(
        root.join("etc/intentic/sway.d/60-lock.conf"),
        "# intentic-lock {\"enabled\":true,\"idleMinutes\":10}\n# idle-minutes 10\n",
    )
    .unwrap();
    std::fs::write(
        root.join("var/lib/intentic-os/screen-lock/idle-minutes"),
        "10\n",
    )
    .unwrap();
    std::fs::write(
        root.join("var/lib/intentic-os/screen-lock/pin"),
        "pbkdf2-sha256$1$00$00\n",
    )
    .unwrap();
    watch.expect("the lock", |line| {
        line["lock"] == serde_json::json!({"enabled": true, "idleMinutes": 10})
    });

    // Killed, the watch leaves no monitor behind. (A shell's `exec cat` tries each folder on PATH in turn, each try a
    // line under the same pid.)
    let mut monitors: Vec<u32> = exec_lines(&watch.log)
        .iter()
        .filter(|line| line.ends_with("nm.fifo") || line.ends_with("pa.fifo"))
        .filter_map(|line| line.split_whitespace().next()?.parse().ok())
        .collect();
    monitors.sort_unstable();
    monitors.dedup();
    assert_eq!(
        monitors.len(),
        2,
        "one exec of each monitor: {:#?}",
        exec_lines(&watch.log)
    );
    drop(watch);
    let until = Instant::now() + PROMPTLY;
    while monitors
        .iter()
        .any(|pid| Path::new(&format!("/proc/{pid}")).exists())
    {
        let zombie = monitors.iter().all(|pid| {
            std::fs::read_to_string(format!("/proc/{pid}/stat"))
                .map(|stat| stat.contains(") Z "))
                .unwrap_or(true)
        });
        if zombie {
            break;
        }
        assert!(
            Instant::now() < until,
            "a monitor outlived the watch: {monitors:?}"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
}
