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
(`ic os bar`) runs the same loop in its own process. Asking the status verbs every 5 s instead would start processes all
day on a machine nobody touches, and a change would take up to 5 s to show.

Each part is read again when its source says it changed (os/events.rs):

- the network and the update when the base (os/base.rs) writes its files anew (inotify), which it is then asked for what
  they mean;
- the sound on the sound server's events, through one `pactl subscribe` child: a sink's volume, mute or arrival, the
  default sink moving, a card's port (headphones plugged in). A sink is there a moment before it is the default, and
  nobody says when it is, so a sound without an output is looked at a few times more;
- the battery on the kernel's power_supply uevents (a charger plugged in or out);
- the lock on its folder (inotify), where `ic os lock` keeps the PIN and the idle time.

Two things drift with no event of their own, the battery's level and a Wi-Fi signal: while there is either, it is read
every 30 s, which starts nothing.

What one burst says (a network coming up says a dozen things in a few milliseconds) is read once, 30 ms after it goes
quiet. */

/// What drifts with no event of its own is read this often.
const DRIFT_EVERY: Duration = Duration::from_secs(30);
/// A burst of events is read once it has been quiet this long…
const QUIET: Duration = Duration::from_millis(30);
/// …or once it has gone on this long, whichever comes first.
const BURST_MOST: Duration = Duration::from_millis(150);
/// A sound without an output is read again after this long, then each time twice as long after, so many times in all: 16 s,
/// which a machine that starts needs little of.
const LOOK_AGAIN: Duration = Duration::from_millis(250);
const LOOKS: u32 = 6;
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
    fn drifts(&self) -> bool {
        self.has_battery() || self.on_wifi()
    }

    /// When what drifts is read again, while anything does.
    fn next_drift(&self) -> Option<Instant> {
        self.drifts().then(|| Instant::now() + DRIFT_EVERY)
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

/// The loop's own memory: the reading, and which reads are failing now.
struct Watcher {
    paths: Paths,
    reading: Reading,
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
            self.reading.network = self.part(Part::Network, "network", read);
        }
        if let Some(read) = sound {
            self.reading.sound = self.part(Part::Sound, "sound", read);
        }
        if stale.has(Part::Power) {
            self.reading.power = Some(power::read_status(&self.paths));
        }
        if stale.has(Part::Update) {
            self.reading.update_staged =
                base::question("Status").is_ok_and(|status| status["waiting"] != "");
        }
        if stale.has(Part::Lock) {
            self.reading.lock = serde_json::to_value(lock::current(&self.paths)).ok();
        }
    }
}

/// Follow the state: `each` hears the whole of it as it starts and again each time it changes, for as long as it
/// answers true. The text bar runs this on a thread of its own; `ic os watch` prints what it hears.
pub fn follow(mut each: impl FnMut(&Value) -> bool) -> Result<()> {
    let paths = Paths::here();
    let (tx, rx) = mpsc::channel();
    // The sources first, so nothing that changes during the first read goes unheard.
    start_sound(tx.clone());
    if !events::on_uevents("power_supply", Event::Stale(Part::Power), tx.clone()) {
        crate::ui::warn("the kernel's device events cannot be read, so a charger is noticed only with the battery's level");
    }
    let folders = vec![
        (lock::folder(&paths), Part::Lock),
        (paths.at("/run/os"), Part::Network),
        (paths.at("/var/lib/os"), Part::Update),
    ];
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
        failing: Vec::new(),
    };
    watcher.read(&Stale {
        parts: PARTS.to_vec(),
    });
    if !each(&watcher.reading.value()) {
        return Ok(());
    }
    let mut due = watcher.reading.next_drift();
    let mut looks = 0;
    let mut look = watcher.reading.next_look(looks);
    // allow(product-polling): blocks on the sources' events; the clocks are for what nobody says anything of: the battery's
    // level and a Wi-Fi signal, which start nothing to read and are read only while there is one, and the few looks at a
    // sound that has no output yet.
    loop {
        let looking = look.is_some_and(|at| due.is_none_or(|due| at <= due));
        let first = match if looking { look } else { due } {
            None => rx.recv().ok(),
            Some(at) => match rx.recv_timeout(at.saturating_duration_since(Instant::now())) {
                Ok(event) => Some(event),
                Err(mpsc::RecvTimeoutError::Timeout) if looking => {
                    looks += 1;
                    Some(Event::Look)
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    if watcher.reading.on_wifi() {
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
        let mut hear = |event| match event {
            Event::Stale(part) => {
                if part == Part::Sound {
                    looks = 0;
                }
                stale.add(part);
            }
            Event::Look => stale.add(Part::Sound),
        };
        hear(first);
        events::coalesce(&rx, QUIET, BURST_MOST, hear);
        if !stale.parts.is_empty() {
            watcher.read(&stale);
        }
        if stale.has(Part::Sound) {
            look = watcher.reading.next_look(looks);
        }
        // A machine that came to Wi-Fi, or to a battery, only now has something to look at from now on.
        if stale.has(Part::Power) || due.is_none() || !watcher.reading.drifts() {
            due = watcher.reading.next_drift();
        }
        if watcher.reading != before && !each(&watcher.reading.value()) {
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
    fn a_battery_and_a_wifi_signal_drift_and_nothing_else_does() {
        assert!(wifi().drifts());
        let mut wired = Reading {
            network: Some(
                json!({"connected": true, "kind": "ethernet", "name": "eth0", "signal": null}),
            ),
            ..wifi()
        };
        assert!(!wired.drifts());
        wired.power = Some(json!({"battery": true, "percent": 9, "charging": false}));
        assert!(wired.drifts());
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
    fn the_battery_and_the_lock_are_read_from_their_files() {
        let root = tempfile::tempdir().expect("tempdir");
        let paths = Paths::under(root.path());
        let mut watcher = Watcher {
            paths,
            reading: Reading::default(),
            failing: Vec::new(),
        };
        let stale = Stale {
            parts: vec![Part::Lock, Part::Power],
        };
        watcher.read(&stale);
        assert_eq!(
            watcher.reading.lock,
            Some(json!({"enabled": false, "idleMinutes": 5}))
        );
        assert_eq!(
            watcher.reading.power,
            Some(json!({"battery": false, "percent": null, "charging": null}))
        );
    }
}
