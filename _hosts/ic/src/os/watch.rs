use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::{base, events, lock, network, power, sound, tool, Paths};
use crate::util::Result;

/* `ic os watch [--json]`: THE SYSTEM BAR'S STATE AS IT CHANGES (2026-12-07). One long-lived process that prints the whole
state as one line of JSON as it starts, then a line each time any of it changes:

    {"network":{…},"sound":{…},"power":{…},"updateStaged":false,"lock":{"enabled":true,"idleMinutes":5}}

`network`, `sound` and `power` are what `ic os network|sound|power status --json` print, `updateStaged` whether an OS
update waits for the next boot, `lock` what `ic os lock status --json` prints; a part whose read failed is null (and
said once on stderr). The desktop app's shell (shell/status.rs) runs one and draws the bar from it, and the text bar
(`ic os bar`) runs the same loop in its own process. Before it, the shell ran the three status verbs every 5 s, each
spawning nmcli or wpctl: about 120k processes a day on a machine nobody touched, and a change took up to 5 s to show.

Each part is read again only when its source says it changed (os/events.rs), never on a clock:

- the network on NetworkManager's D-Bus signals, through one `gdbus monitor` child (or `nmcli monitor` where there is no
  gdbus). Device and connection state changes are read again with nmcli; the strength of the access point in use comes
  inside NetworkManager's own signal and is taken from it as it is, so a Wi-Fi signal that wavers starts nothing;
- the sound on the sound server's events, through one `pactl subscribe` child: a sink's volume, mute or arrival, the
  default sink moving, a card's port (headphones plugged in). A sink is there a moment before it is the default, and
  nobody says when it is, so a sound without an output is looked at a few times more;
- the battery on the kernel's power_supply uevents (a charger plugged in or out), and, while there is a battery, a read
  of its level every 30 s: sysfs has no event for a level that drifts down, and that read opens files, it starts nothing;
- on Intentic OS's own base (os/base.rs) the network and the update are read again when the base writes its files anew,
  and a Wi-Fi signal with the battery's level;
- the update on `/run/ostree/staged-deployment` appearing or going (inotify), the file bootc's staging writes;
- the lock on its folder (inotify), where `ic os lock` keeps the PIN and the idle time.

What one burst says (a network coming up says a dozen things in a few milliseconds) is read once, 30 ms after it goes
quiet. */

/// The battery's level drifts with no event of its own: read while there is a battery, this often.
const BATTERY_EVERY: Duration = Duration::from_secs(30);
/// A burst of events is read once it has been quiet this long…
const QUIET: Duration = Duration::from_millis(30);
/// …or once it has gone on this long, whichever comes first.
const BURST_MOST: Duration = Duration::from_millis(150);
/// A sound without an output is read again after this long, then each time twice as long after, so many times in all: 16 s,
/// which a machine that starts needs little of.
const LOOK_AGAIN: Duration = Duration::from_millis(250);
const LOOKS: u32 = 6;
/// gdbus answers from NetworkManager's memory.
const GDBUS_LIMIT: Duration = Duration::from_secs(5);

const NM: &str = "org.freedesktop.NetworkManager";

/// A part of the state, read on its own.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Part {
    Network,
    Sound,
    Power,
    Update,
    Lock,
}

const PARTS: [Part; 5] = [
    Part::Network,
    Part::Sound,
    Part::Power,
    Part::Update,
    Part::Lock,
];

/// What the sources say.
#[derive(Clone, Debug, PartialEq, Eq)]
enum Event {
    /// The part may have changed: read it again.
    Stale(Part),
    /// Time to look again at a sound that has no output yet.
    Look,
    /// What NetworkManager said, already sorted (`nm_said`).
    Network(NmSaid),
}

/// What one line of `gdbus monitor` on NetworkManager means for the network's status.
#[derive(Clone, Debug, PartialEq, Eq)]
enum NmSaid {
    /// Nothing the status shows: an access point in reach seen again, a lease renewed, a scan's bookkeeping.
    Nothing,
    /// A device, a connection or NetworkManager itself changed state: read the status again.
    Changed,
    /// The access point at this path hears at this strength now (0-100).
    Strength(String, u8),
    /// A Wi-Fi device moved to another access point (or off one): read again, and learn which it is on.
    Moved,
    /// NetworkManager came or went: read again, and forget what was learnt of it.
    Restarted,
}

/// The properties whose change is a change in what the status shows. `ActiveAccessPoint` is [`NmSaid::Moved`]; the
/// rest (`LastScan`, `AccessPoints`, `Bitrate`, the IP and DHCP configs, `Connectivity`) are NetworkManager's
/// housekeeping, some of it every few seconds.
const STATUS_PROPERTIES: [&str; 7] = [
    "State",
    "ActiveConnection",
    "ActiveConnections",
    "PrimaryConnection",
    "WirelessEnabled",
    "Devices",
    "Id",
];

/// One line of `gdbus monitor --system --dest org.freedesktop.NetworkManager`, sorted: `<path>: <interface>.<member>
/// (<arguments in GVariant text>)`, or one of gdbus's own lines about who owns the name. Pure.
fn nm_said(line: &str) -> NmSaid {
    if line.starts_with("The name ") {
        return NmSaid::Restarted;
    }
    let Some((path, rest)) = line.split_once(": ") else {
        return NmSaid::Nothing;
    };
    if !path.starts_with('/') {
        return NmSaid::Nothing;
    }
    let (call, arguments) = rest.split_once(" (").unwrap_or((rest, ""));
    let member = call.rsplit('.').next().unwrap_or_default();
    match member {
        "StateChanged" | "DeviceAdded" | "DeviceRemoved" => NmSaid::Changed,
        "PropertiesChanged" => {
            let keys = gvariant_keys(arguments);
            if path.contains("/AccessPoint/") {
                return match strength(arguments) {
                    Some(signal) => NmSaid::Strength(path.to_string(), signal),
                    None => NmSaid::Nothing,
                };
            }
            if keys.contains(&"ActiveAccessPoint") {
                NmSaid::Moved
            } else if keys.iter().any(|key| STATUS_PROPERTIES.contains(key)) {
                NmSaid::Changed
            } else {
                NmSaid::Nothing
            }
        }
        _ => NmSaid::Nothing,
    }
}

/// The keys of the dictionaries in a GVariant text (`{'Strength': <byte 0x48>, 'LastSeen': <1234>}` → Strength,
/// LastSeen). Pure.
fn gvariant_keys(text: &str) -> Vec<&str> {
    text.match_indices("': <")
        .filter_map(|(end, _)| {
            let start = text[..end].rfind('\'')?;
            Some(&text[start + 1..end])
        })
        .collect()
}

/// The `Strength` an access point's PropertiesChanged carries: GVariant prints a byte as `<byte 0x48>`. Pure.
fn strength(text: &str) -> Option<u8> {
    let after = text.split_once("'Strength': <")?.1;
    let value = after.split('>').next()?.trim();
    let number = value.strip_prefix("byte ").unwrap_or(value).trim();
    let parsed = match number.strip_prefix("0x") {
        Some(hex) => u8::from_str_radix(hex, 16).ok()?,
        None => number.parse().ok()?,
    };
    Some(parsed.min(100))
}

/// The object path in what `gdbus call` answered: `(objectpath '/org/…/Devices/3',)` or `(<objectpath '/…'>,)`. Pure.
fn object_path(said: &str) -> Option<String> {
    let after = said.split_once("objectpath '")?.1;
    let path = after.split('\'').next()?;
    (path.starts_with('/')).then(|| path.to_string())
}

/// Whether a line of `pactl subscribe` (`Event 'change' on sink #49`) is about what the sound status shows: a sink, the
/// server (its default sink), a card (its port). A stream starting or a client connecting is not. Pure.
fn sound_said(line: &str) -> bool {
    let Some(rest) = line.strip_prefix("Event '") else {
        return false;
    };
    let facility = rest
        .split_once("' on ")
        .map(|(_, on)| on.split(" #").next().unwrap_or(on))
        .unwrap_or_default();
    matches!(facility, "sink" | "server" | "card")
}

/// Everything the watch prints, as last read.
#[derive(Clone, Debug, Default, PartialEq)]
struct Reading {
    network: Option<Value>,
    sound: Option<Value>,
    power: Option<Value>,
    update_staged: bool,
    lock: Option<Value>,
}

impl Reading {
    fn value(&self) -> Value {
        json!({
            "network": self.network,
            "sound": self.sound,
            "power": self.power,
            "updateStaged": self.update_staged,
            "lock": self.lock,
        })
    }

    /// Whether a battery is there to read the level of.
    fn has_battery(&self) -> bool {
        self.power
            .as_ref()
            .is_some_and(|power| power["battery"] == true)
    }

    /// Whether something shown here changes without anybody saying so.
    fn drifts(&self, on_base: bool) -> bool {
        self.has_battery() || (on_base && self.on_wifi())
    }

    /// When a sound without an output is read again, while it still may get one.
    fn next_look(&self, looks: u32) -> Option<Instant> {
        let silent = self
            .sound
            .as_ref()
            .is_some_and(|sound| sound["output"].is_null());
        (silent && looks < LOOKS).then(|| Instant::now() + LOOK_AGAIN * (1 << looks))
    }

    fn on_wifi(&self) -> bool {
        self.network
            .as_ref()
            .is_some_and(|network| network["kind"] == "wifi")
    }

    /// Take a strength NetworkManager reported for the access point in use. Pure.
    fn with_signal(&mut self, signal: u8) -> bool {
        match self.network.as_mut() {
            Some(network) if network["kind"] == "wifi" && network["connected"] == true => {
                if network["signal"] == json!(signal) {
                    return false;
                }
                network["signal"] = json!(signal);
                true
            }
            _ => false,
        }
    }
}

/// Where the network's events come from, which decides what can be learnt from them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum NetworkSource {
    /// `gdbus monitor`: every signal, the access point's strength among them.
    Gdbus,
    /// `nmcli monitor`: that something changed.
    Nmcli,
}

/// The network's monitor: gdbus where it is (it is glib's, which NetworkManager needs), else nmcli's own.
fn start_network(
    tx: mpsc::Sender<Event>,
    source: std::sync::Arc<std::sync::Mutex<Option<NetworkSource>>>,
) {
    let fallback_tx = tx.clone();
    let fallback_source = source.clone();
    events::follow_lines(
        "gdbus monitor",
        || {
            let mut command = std::process::Command::new("gdbus");
            command.args(["monitor", "--system", "--dest", NM]);
            command
        },
        move |said| match said {
            // gdbus opens by saying who owns NetworkManager's name, which is read as a restart below.
            events::Said::Started => {
                *source.lock().expect("source") = Some(NetworkSource::Gdbus);
                true
            }
            events::Said::Line(line) => match nm_said(line) {
                NmSaid::Nothing => true,
                said => tx.send(Event::Network(said)).is_ok(),
            },
            events::Said::Missing => {
                start_nmcli_monitor(fallback_tx.clone(), fallback_source.clone());
                false
            }
        },
    );
}

fn start_nmcli_monitor(
    tx: mpsc::Sender<Event>,
    source: std::sync::Arc<std::sync::Mutex<Option<NetworkSource>>>,
) {
    events::follow_lines(
        "nmcli monitor",
        || {
            let mut command = std::process::Command::new("nmcli");
            command.arg("monitor");
            command
        },
        move |said| match said {
            events::Said::Started => {
                *source.lock().expect("source") = Some(NetworkSource::Nmcli);
                tx.send(Event::Stale(Part::Network)).is_ok()
            }
            // It opens by saying NetworkManager runs, which is no change.
            events::Said::Line(line) if line.trim() == "NetworkManager is running" => true,
            events::Said::Line(_) => tx.send(Event::Stale(Part::Network)).is_ok(),
            events::Said::Missing => {
                crate::ui::warn(
                    "neither gdbus nor nmcli is here, so the network is read once and not followed",
                );
                false
            }
        },
    );
}

fn start_sound(tx: mpsc::Sender<Event>) {
    events::follow_lines(
        "pactl subscribe",
        || {
            let mut command = tool::in_session("pactl");
            command.arg("subscribe");
            command
        },
        move |said| match said {
            events::Said::Started => tx.send(Event::Stale(Part::Sound)).is_ok(),
            events::Said::Line(line) => {
                !sound_said(line) || tx.send(Event::Stale(Part::Sound)).is_ok()
            }
            events::Said::Missing => {
                crate::ui::warn("pactl is not here, so the sound is read once and not followed");
                false
            }
        },
    );
}

/// Which access point the Wi-Fi device `device` is on, as NetworkManager names it on D-Bus.
fn active_access_point(device: &str) -> Option<String> {
    let gdbus = |args: &[&str]| tool::capture("gdbus", args, GDBUS_LIMIT).ok();
    let device_path = object_path(&gdbus(&[
        "call",
        "--system",
        "--dest",
        NM,
        "--object-path",
        "/org/freedesktop/NetworkManager",
        "--method",
        "org.freedesktop.NetworkManager.GetDeviceByIpIface",
        device,
    ])?)?;
    object_path(&gdbus(&[
        "call",
        "--system",
        "--dest",
        NM,
        "--object-path",
        &device_path,
        "--method",
        "org.freedesktop.DBus.Properties.Get",
        "org.freedesktop.NetworkManager.Device.Wireless",
        "ActiveAccessPoint",
    ])?)
    .filter(|path| path != "/")
}

/// Which parts wait to be read again.
#[derive(Default)]
struct Stale {
    parts: Vec<Part>,
}

impl Stale {
    fn add(&mut self, part: Part) {
        if !self.parts.contains(&part) {
            self.parts.push(part);
        }
    }

    fn has(&self, part: Part) -> bool {
        self.parts.contains(&part)
    }
}

/// A read on a thread of its own, as it came back.
fn joined<T>(result: std::thread::Result<Result<T>>) -> Result<T> {
    result.unwrap_or_else(|_| Err(crate::util::Fail("the read stopped short".into())))
}

/// The loop's own memory: the reading, which access point the Wi-Fi is on, which reads are failing now.
struct Watcher {
    paths: Paths,
    reading: Reading,
    source: std::sync::Arc<std::sync::Mutex<Option<NetworkSource>>>,
    access_point: Option<String>,
    failing: Vec<Part>,
}

impl Watcher {
    /// A part of the reading: None when its read failed, said once when it starts failing.
    fn part(&mut self, part: Part, what: &str, read: Result<Value>) -> Option<Value> {
        match read {
            Ok(value) => {
                self.failing.retain(|p| *p != part);
                Some(value)
            }
            Err(err) => {
                if !self.failing.contains(&part) {
                    self.failing.push(part);
                    crate::ui::warn(&format!("the {what} could not be read: {}", err.0));
                }
                None
            }
        }
    }

    /// Read again what is stale, the slow two side by side.
    fn read(&mut self, stale: &Stale) {
        let (network, sound) = std::thread::scope(|scope| {
            let network = stale
                .has(Part::Network)
                .then(|| scope.spawn(network::read_status));
            let sound = stale
                .has(Part::Sound)
                .then(|| scope.spawn(sound::read_status));
            (
                network.map(|handle| joined(handle.join())),
                sound.map(|handle| joined(handle.join())),
            )
        });
        if let Some(read) = network {
            let (status, wifi) = match read {
                Ok((status, wifi)) => (Ok(status), wifi),
                Err(err) => (Err(err), None),
            };
            self.reading.network = self.part(Part::Network, "network", status);
            match wifi {
                None => self.access_point = None,
                Some(device) => {
                    let gdbus = *self.source.lock().expect("source") == Some(NetworkSource::Gdbus);
                    if gdbus && self.access_point.is_none() {
                        self.access_point = active_access_point(&device);
                    }
                }
            }
        }
        if let Some(read) = sound {
            self.reading.sound = self.part(Part::Sound, "sound", read);
        }
        if stale.has(Part::Power) {
            self.reading.power = Some(power::read_status(&self.paths));
        }
        if stale.has(Part::Update) {
            self.reading.update_staged = if base::here() {
                base::question("Status").is_ok_and(|status| status["waiting"] != "")
            } else {
                self.paths.ostree_run().join("staged-deployment").exists()
            };
        }
        if stale.has(Part::Lock) {
            self.reading.lock = serde_json::to_value(lock::current(&self.paths)).ok();
        }
    }

    /// What one event asks of the next read; a strength for the access point in use is taken on the spot.
    fn heard(&mut self, event: Event, stale: &mut Stale) -> bool {
        match event {
            Event::Stale(part) => stale.add(part),
            Event::Look => stale.add(Part::Sound),
            Event::Network(NmSaid::Nothing) => {}
            Event::Network(NmSaid::Changed) => stale.add(Part::Network),
            Event::Network(NmSaid::Moved | NmSaid::Restarted) => {
                self.access_point = None;
                stale.add(Part::Network);
            }
            Event::Network(NmSaid::Strength(path, signal)) => {
                if self.access_point.as_deref() == Some(path.as_str()) {
                    return self.reading.with_signal(signal);
                }
            }
        }
        false
    }
}

/// Follow the state: `each` hears the whole of it as it starts and again each time it changes, for as long as it
/// answers true. The text bar runs this on a thread of its own; `ic os watch` prints what it hears.
pub fn follow(mut each: impl FnMut(&Value) -> bool) -> Result<()> {
    let paths = Paths::here();
    let (tx, rx) = mpsc::channel();
    let source = std::sync::Arc::new(std::sync::Mutex::new(None));
    // The sources first, so nothing that changes during the first read goes unheard.
    // On Intentic OS's own base each of the two is a file in a folder, written anew when it changes.
    let on_base = base::here();
    if !on_base {
        start_network(tx.clone(), source.clone());
    }
    start_sound(tx.clone());
    if !events::on_uevents("power_supply", Event::Stale(Part::Power), tx.clone()) {
        crate::ui::warn("the kernel's device events cannot be read, so a charger is noticed only with the battery's level");
    }
    let mut folders = vec![(lock::folder(&paths), Part::Lock)];
    if on_base {
        folders.push((paths.at("/run/os"), Part::Network));
        folders.push((paths.at("/var/lib/os"), Part::Update));
    } else {
        folders.push((paths.ostree_run(), Part::Update));
    }
    let (file_tx, file_rx) = mpsc::channel();
    if events::watch_dirs(folders, file_tx).is_some() {
        let tx = tx.clone();
        std::thread::spawn(move || {
            for part in file_rx {
                if tx.send(Event::Stale(part)).is_err() {
                    return;
                }
            }
        });
    }
    let mut watcher = Watcher {
        paths,
        reading: Reading::default(),
        source,
        access_point: None,
        failing: Vec::new(),
    };
    watcher.read(&Stale {
        parts: PARTS.to_vec(),
    });
    if !each(&watcher.reading.value()) {
        return Ok(());
    }
    let mut battery_due = watcher
        .reading
        .drifts(on_base)
        .then(|| Instant::now() + BATTERY_EVERY);
    let mut looks = 0;
    let mut look = watcher.reading.next_look(looks);
    // allow(product-polling): blocks on the sources' events; the clocks are the battery's level, which sysfs gives no
    // event for as it drifts, read (files, no process) every 30 s and only while there is a battery, and the few looks at
    // a sound that has no output yet.
    loop {
        let looking = look.is_some_and(|at| battery_due.is_none_or(|due| at <= due));
        let first = match if looking { look } else { battery_due } {
            None => rx.recv().ok(),
            Some(due) => match rx.recv_timeout(due.saturating_duration_since(Instant::now())) {
                Ok(event) => Some(event),
                Err(mpsc::RecvTimeoutError::Timeout) if looking => {
                    looks += 1;
                    Some(Event::Look)
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    // The base does not say when a Wi-Fi signal wavers, so it is read with the battery.
                    if on_base && watcher.reading.on_wifi() {
                        let _ = tx.send(Event::Stale(Part::Network));
                    }
                    Some(Event::Stale(Part::Power))
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => None,
            },
        };
        // Never while this function holds `tx`; said rather than unwrapped.
        let Some(first) = first else {
            return Ok(());
        };
        let before = watcher.reading.clone();
        let mut stale = Stale::default();
        let mut changed = false;
        let mut hear = |event| {
            if matches!(event, Event::Stale(Part::Sound)) {
                looks = 0;
            }
            changed |= watcher.heard(event, &mut stale);
        };
        hear(first);
        events::coalesce(&rx, QUIET, BURST_MOST, hear);
        if !stale.parts.is_empty() {
            watcher.read(&stale);
        }
        if stale.has(Part::Sound) {
            look = watcher.reading.next_look(looks);
        }
        if stale.has(Part::Power) {
            battery_due = watcher
                .reading
                .drifts(on_base)
                .then(|| Instant::now() + BATTERY_EVERY);
        }
        if (changed || watcher.reading != before) && !each(&watcher.reading.value()) {
            return Ok(());
        }
    }
}

/// `ic os watch [--json]`: a line of JSON per state with `--json`, else a line for a person. Ends when whoever reads it
/// stops reading.
pub fn run(json: bool) -> Result<()> {
    use std::io::Write as _;
    if json {
        crate::ui::send_human_to_stderr();
    }
    follow(|state| {
        let mut out = std::io::stdout().lock();
        let line = if json {
            state.to_string()
        } else {
            human(state)
        };
        writeln!(out, "{line}").and_then(|()| out.flush()).is_ok()
    })
}

/// The state in a line for a person. Pure.
fn human(state: &Value) -> String {
    let network = match &state["network"] {
        Value::Null => "network unknown".to_string(),
        network if network["connected"] != true => "offline".to_string(),
        network if network["kind"] == "ethernet" => "wired".to_string(),
        network => match (network["name"].as_str(), network["signal"].as_u64()) {
            (Some(name), Some(signal)) => format!("Wi-Fi {name} ({signal}%)"),
            (Some(name), None) => format!("Wi-Fi {name}"),
            _ => "Wi-Fi".to_string(),
        },
    };
    let sound = match &state["sound"] {
        Value::Null => "sound unknown".to_string(),
        sound if sound["output"].is_null() => "no speaker".to_string(),
        sound if sound["muted"] == true => "muted".to_string(),
        sound => format!("sound {}%", sound["volume"]),
    };
    let mut parts = vec![network, sound];
    if state["power"]["battery"] == true {
        let charging = if state["power"]["charging"] == true {
            ", charging"
        } else {
            ""
        };
        parts.push(match state["power"]["percent"].as_u64() {
            Some(percent) => format!("battery {percent}%{charging}"),
            None => format!("battery{charging}"),
        });
    }
    if state["updateStaged"] == true {
        parts.push("update ready".into());
    }
    if state["lock"]["enabled"] == true {
        parts.push("screen lock on".into());
    }
    parts.join(" · ")
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Lines as gdbus 2.86 prints them for NetworkManager 1.56's signals (the shapes of g_variant_print).
    #[test]
    fn networkmanagers_signals_are_sorted_by_what_the_status_shows() {
        let ap = "/org/freedesktop/NetworkManager/AccessPoint/23";
        assert_eq!(
            nm_said(&format!("{ap}: org.freedesktop.DBus.Properties.PropertiesChanged ('org.freedesktop.NetworkManager.AccessPoint', {{'Strength': <byte 0x48>, 'LastSeen': <12034>}}, @as [])")),
            NmSaid::Strength(ap.into(), 72)
        );
        // An access point in reach seen again, with no strength: nothing.
        assert_eq!(
            nm_said(&format!("{ap}: org.freedesktop.DBus.Properties.PropertiesChanged ('org.freedesktop.NetworkManager.AccessPoint', {{'LastSeen': <12090>}}, @as [])")),
            NmSaid::Nothing
        );
        let device = "/org/freedesktop/NetworkManager/Devices/3";
        assert_eq!(
            nm_said(&format!("{device}: org.freedesktop.NetworkManager.Device.StateChanged (uint32 100, uint32 70, uint32 0)")),
            NmSaid::Changed
        );
        assert_eq!(
            nm_said(&format!("{device}: org.freedesktop.DBus.Properties.PropertiesChanged ('org.freedesktop.NetworkManager.Device.Wireless', {{'ActiveAccessPoint': <objectpath '/org/freedesktop/NetworkManager/AccessPoint/7'>}}, @as [])")),
            NmSaid::Moved
        );
        assert_eq!(
            nm_said(&format!("{device}: org.freedesktop.DBus.Properties.PropertiesChanged ('org.freedesktop.NetworkManager.Device', {{'State': <uint32 30>, 'StateReason': <(uint32 30, uint32 40)>}}, @as [])")),
            NmSaid::Changed
        );
        // A scan's bookkeeping, a bitrate, a lease renewed, connectivity checked: NetworkManager's own, every few seconds.
        for line in [
            format!("{device}: org.freedesktop.DBus.Properties.PropertiesChanged ('org.freedesktop.NetworkManager.Device.Wireless', {{'LastScan': <int64 4180223>}}, @as [])"),
            format!("{device}: org.freedesktop.DBus.Properties.PropertiesChanged ('org.freedesktop.NetworkManager.Device.Wireless', {{'Bitrate': <uint32 866700>}}, @as [])"),
            format!("{device}: org.freedesktop.NetworkManager.Device.Wireless.AccessPointAdded (objectpath '{ap}',)"),
            "/org/freedesktop/NetworkManager/DHCP4Config/5: org.freedesktop.DBus.Properties.PropertiesChanged ('org.freedesktop.NetworkManager.DHCP4Config', {'Options': <{'expiry': <'1765100000'>}>}, @as [])".to_string(),
            "/org/freedesktop/NetworkManager: org.freedesktop.DBus.Properties.PropertiesChanged ('org.freedesktop.NetworkManager', {'Connectivity': <uint32 4>}, @as [])".to_string(),
            "Monitoring signals from all objects owned by org.freedesktop.NetworkManager".to_string(),
            String::new(),
        ] {
            assert_eq!(nm_said(&line), NmSaid::Nothing, "{line}");
        }
        assert_eq!(
            nm_said("/org/freedesktop/NetworkManager: org.freedesktop.DBus.Properties.PropertiesChanged ('org.freedesktop.NetworkManager', {'PrimaryConnection': <objectpath '/org/freedesktop/NetworkManager/ActiveConnection/4'>, 'State': <uint32 70>}, @as [])"),
            NmSaid::Changed
        );
        assert_eq!(
            nm_said("/org/freedesktop/NetworkManager/ActiveConnection/4: org.freedesktop.NetworkManager.Connection.Active.StateChanged (uint32 2, uint32 0)"),
            NmSaid::Changed
        );
        assert_eq!(
            nm_said("/org/freedesktop/NetworkManager: org.freedesktop.NetworkManager.DeviceAdded (objectpath '/org/freedesktop/NetworkManager/Devices/9',)"),
            NmSaid::Changed
        );
        assert_eq!(
            nm_said("The name org.freedesktop.NetworkManager is owned by :1.7"),
            NmSaid::Restarted
        );
        assert_eq!(
            nm_said("The name org.freedesktop.NetworkManager does not have an owner"),
            NmSaid::Restarted
        );
    }

    #[test]
    fn a_strength_is_read_as_gvariant_prints_it_and_never_above_100() {
        assert_eq!(strength("{'Strength': <byte 0x48>}"), Some(72));
        assert_eq!(strength("{'Strength': <byte 0xff>}"), Some(100));
        assert_eq!(strength("{'Strength': <byte 7>}"), Some(7));
        assert_eq!(strength("{'LastSeen': <1>}"), None);
        assert_eq!(strength("{'Strength': <'loud'>}"), None);
        assert_eq!(
            gvariant_keys("('x', {'Strength': <byte 0x48>, 'LastSeen': <12>}, @as [])"),
            vec!["Strength", "LastSeen"]
        );
    }

    #[test]
    fn gdbus_calls_answer_with_an_object_path() {
        assert_eq!(
            object_path("(objectpath '/org/freedesktop/NetworkManager/Devices/3',)\n"),
            Some("/org/freedesktop/NetworkManager/Devices/3".into())
        );
        assert_eq!(
            object_path("(<objectpath '/org/freedesktop/NetworkManager/AccessPoint/7'>,)"),
            Some("/org/freedesktop/NetworkManager/AccessPoint/7".into())
        );
        assert_eq!(object_path("(<objectpath '/'>,)"), Some("/".into()));
        assert_eq!(object_path("Error: GDBus.Error:org.freedesktop.NetworkManager.UnknownDevice: No device found for the requested iface."), None);
    }

    #[test]
    fn only_a_sink_the_server_or_a_card_changes_the_sound_status() {
        for line in [
            "Event 'change' on sink #49",
            "Event 'new' on sink #61",
            "Event 'remove' on sink #61",
            "Event 'change' on server #-1",
            "Event 'change' on card #45",
        ] {
            assert!(sound_said(line), "{line}");
        }
        for line in [
            "Event 'new' on sink-input #120",
            "Event 'remove' on source-output #7",
            "Event 'new' on client #300",
            "Event 'change' on source #50",
            "Connection failure: Connection refused",
            "",
        ] {
            assert!(!sound_said(line), "{line}");
        }
    }

    fn wifi() -> Reading {
        Reading {
            network: Some(
                json!({"connected": true, "kind": "wifi", "name": "Home Fiber", "signal": 72}),
            ),
            sound: Some(json!({"volume": 40, "muted": false, "output": "Speakers"})),
            power: Some(json!({"battery": false, "percent": null, "charging": null})),
            update_staged: false,
            lock: Some(json!({"enabled": false, "idleMinutes": 5})),
        }
    }

    #[test]
    fn the_strength_of_the_access_point_in_use_is_taken_without_reading_anything() {
        let mut watcher = Watcher {
            paths: Paths::under(std::path::Path::new("/nonexistent")),
            reading: wifi(),
            source: std::sync::Arc::new(std::sync::Mutex::new(Some(NetworkSource::Gdbus))),
            access_point: Some("/ap/7".into()),
            failing: Vec::new(),
        };
        let mut stale = Stale::default();
        assert!(watcher.heard(
            Event::Network(NmSaid::Strength("/ap/7".into(), 60)),
            &mut stale
        ));
        assert_eq!(
            watcher.reading.network.as_ref().unwrap()["signal"],
            json!(60)
        );
        // The same again is no news; another access point in reach is none of the status's business.
        assert!(!watcher.heard(
            Event::Network(NmSaid::Strength("/ap/7".into(), 60)),
            &mut stale
        ));
        assert!(!watcher.heard(
            Event::Network(NmSaid::Strength("/ap/9".into(), 20)),
            &mut stale
        ));
        assert!(stale.parts.is_empty());
        // Moving to another access point forgets this one and reads the network again.
        assert!(!watcher.heard(Event::Network(NmSaid::Moved), &mut stale));
        assert_eq!(watcher.access_point, None);
        assert_eq!(stale.parts, vec![Part::Network]);
        assert!(!watcher.heard(
            Event::Network(NmSaid::Strength("/ap/7".into(), 10)),
            &mut stale
        ));
        // On a wire there is no signal to take.
        let mut wired = Reading {
            network: Some(
                json!({"connected": true, "kind": "ethernet", "name": "Wired", "signal": null}),
            ),
            ..wifi()
        };
        assert!(!wired.with_signal(50));
    }

    #[test]
    fn a_reading_is_the_bars_shape_with_the_lock_beside_it() {
        assert_eq!(
            wifi().value(),
            json!({
                "network": {"connected": true, "kind": "wifi", "name": "Home Fiber", "signal": 72},
                "sound": {"volume": 40, "muted": false, "output": "Speakers"},
                "power": {"battery": false, "percent": null, "charging": null},
                "updateStaged": false,
                "lock": {"enabled": false, "idleMinutes": 5}
            })
        );
        assert_eq!(
            Reading::default().value(),
            json!({"network": null, "sound": null, "power": null, "updateStaged": false, "lock": null})
        );
        assert_eq!(human(&wifi().value()), "Wi-Fi Home Fiber (72%) · sound 40%");
        let mut busy = wifi();
        busy.power = Some(json!({"battery": true, "percent": 9, "charging": true}));
        busy.update_staged = true;
        busy.lock = Some(json!({"enabled": true, "idleMinutes": 5}));
        assert_eq!(
            human(&busy.value()),
            "Wi-Fi Home Fiber (72%) · sound 40% · battery 9%, charging · update ready · screen lock on"
        );
    }

    #[test]
    fn the_update_and_the_lock_are_read_from_their_files() {
        let root = tempfile::tempdir().expect("tempdir");
        let paths = Paths::under(root.path());
        let mut watcher = Watcher {
            paths: paths.clone(),
            reading: Reading::default(),
            source: std::sync::Arc::new(std::sync::Mutex::new(None)),
            access_point: None,
            failing: Vec::new(),
        };
        let stale = Stale {
            parts: vec![Part::Update, Part::Lock, Part::Power],
        };
        watcher.read(&stale);
        assert!(!watcher.reading.update_staged);
        assert_eq!(
            watcher.reading.lock,
            Some(json!({"enabled": false, "idleMinutes": 5}))
        );
        assert_eq!(
            watcher.reading.power,
            Some(json!({"battery": false, "percent": null, "charging": null}))
        );
        std::fs::create_dir_all(paths.ostree_run()).unwrap();
        std::fs::write(paths.ostree_run().join("staged-deployment"), b"").unwrap();
        watcher.read(&stale);
        assert!(watcher.reading.update_staged);
    }
}
