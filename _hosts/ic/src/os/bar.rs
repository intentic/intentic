//! The desktop bar's i3bar stream. Reads fail closed to an absent block so an older `ic` is quiet.
//!
//! The network, the sound, the battery and a staged update come from the loop `ic os watch` runs (watch.rs), in this
//! process, so a block changes the moment its source says so and an idle machine starts nothing for them. _(2026-12-07)
//! Each was a spawned `ic os … status` on a clock (network and sound every 5 s, the battery every 30 s, `ic os status`
//! and its sudo bootc every 3 minutes) and the clock a spawned `date` every 15 s._ swaybar stops the whole process group
//! (SIGSTOP) while the bar is hidden, which it is whenever the app draws the bar, and starts it again when it shows.
//!
//! Its first block names the sandbox whose window has the keyboard, as sway attests it (security-context-v1): a trusted
//! sandbox's windows wear no title, so the bar says whose they are. Nothing for the system's own windows.

use std::io::{BufRead, Write};
use std::process::Command;
use std::sync::mpsc;
use std::time::Duration;

use intentic_sway_ipc as ipc;
use serde_json::{json, Value};

use crate::util::Result;

/// The sandbox whose window has the keyboard, and how far its owner trusts it.
type Focus = (String, ipc::Tier);

#[derive(Default)]
struct Snapshot {
    focus: Option<Focus>,
    attention: Option<Value>,
    network: Option<Value>,
    sound: Option<Value>,
    power: Option<Value>,
    update_staged: bool,
    clock: String,
}

/// Only JSON values enter the formatter; it never reads the machine or writes a protocol delimiter.
fn blocks(snapshot: &Snapshot) -> Value {
    let mut blocks = Vec::new();
    let mut block = |name: &str, text: String, color: &str| {
        blocks.push(json!({"name": name, "full_text": text, "color": color,
            "separator": false, "separator_block_width": 20}));
    };
    if let Some((slug, tier)) = &snapshot.focus {
        // An ordinary sandbox's in its frames' amber; a trusted one's plain, as its windows are.
        block(
            "focus",
            format!("{slug}'s window"),
            if *tier == ipc::Tier::Trusted {
                "#e6e6ef"
            } else {
                "#ffca68"
            },
        );
    }
    let count = |key| {
        snapshot
            .attention
            .as_ref()
            .and_then(|a| a[key].as_u64())
            .unwrap_or(0)
    };
    if count("needsYou") > 0 {
        block(
            "attention",
            format!("{} need you", count("needsYou")),
            "#f2b86b",
        );
    }
    if count("working") > 0 {
        block(
            "working",
            format!("{} working", count("working")),
            "#a6a8b6",
        );
    }
    if let Some(network) = &snapshot.network {
        if let Some(connected) = network["connected"].as_bool() {
            let text = if !connected {
                "Offline"
            } else if network["kind"] == "ethernet" {
                "Wired"
            } else {
                network["name"]
                    .as_str()
                    .filter(|name| !name.is_empty())
                    .unwrap_or("Wi-Fi")
            };
            block("network", text.to_string(), "#e6e6ef");
        }
    }
    if let Some(sound) = &snapshot.sound {
        if let (Some(volume), Some(muted)) = (sound["volume"].as_f64(), sound["muted"].as_bool()) {
            block(
                "sound",
                if muted {
                    "Muted".into()
                } else {
                    format!("Sound {}%", volume.clamp(0.0, 100.0).round() as u8)
                },
                "#e6e6ef",
            );
        }
    }
    if let Some(power) = snapshot.power.as_ref().filter(|p| p["battery"] == true) {
        if let Some(percent) = power["percent"].as_f64() {
            let percent = percent.clamp(0.0, 100.0).round() as u8;
            let charging = power["charging"] == true;
            block(
                "power",
                format!(
                    "{} {percent}%",
                    if charging { "Charging" } else { "Battery" }
                ),
                // Running low on battery, in the same amber as what needs the owner.
                if !charging && percent <= 15 {
                    "#f2b86b"
                } else {
                    "#e6e6ef"
                },
            );
        }
    }
    if snapshot.update_staged {
        block("update", "Update ready".into(), "#b6a0ff");
    }
    block("clock", snapshot.clock.clone(), "#e6e6ef");
    Value::Array(blocks)
}

fn click_link(snapshot: &Snapshot, name: &str) -> Option<String> {
    match name {
        "attention" => {
            let row = snapshot.attention.as_ref()?["sandboxes"]
                .as_array()?
                .iter()
                .find(|row| {
                    row["needsYou"].as_u64().unwrap_or(0) > 0 && row["platformId"].is_string()
                })?;
            let id = row["platformId"].as_str()?;
            // The shell link carries a platform id, never a URL or command supplied by a sandbox.
            if id.is_empty()
                || id.len() > 64
                || !id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
            {
                return None;
            }
            Some(format!("intentic://shell?open=sandbox&id={id}&at=agents"))
        }
        "network" | "sound" | "power" | "update" => Some("intentic://shell?open=device".into()),
        _ => None,
    }
}

/// The sandbox that owns the focused window in a tree from `GET_TREE`, by the security context sway attests; None for
/// the system's own windows, a window whose sandbox sway does not name, or a Space with no window. Pure.
fn focus_of(tree: &Value) -> Option<Focus> {
    let window = ipc::focused(tree)?;
    let tier = ipc::sandbox_tier(window)?;
    let slug = window["sandbox_app_id"]
        .as_str()
        .filter(|slug| crate::sandbox::is_slug(slug))?;
    Some((slug.to_string(), tier))
}

/// Whether a sway event can move the keyboard to another window: focus itself, a window opening or closing (closing the
/// focused one hands it on, or leaves a Space with none), a window moving away, a Space chosen. Pure.
fn moves_focus(kind: u32, event: &Value) -> bool {
    match kind {
        ipc::EVENT_WINDOW => matches!(
            event["change"].as_str(),
            Some("focus" | "new" | "close" | "move")
        ),
        ipc::EVENT_WORKSPACE => event["change"] == "focus",
        _ => false,
    }
}

/// Follow the keyboard: the owner of the focused window again at each sway event that can move it. Waits for a sway
/// to watch, and starts again when the session does.
fn watch_focus(tx: mpsc::Sender<Event>) {
    // allow(product-polling): blocks on sway's events; the sleep is the retry after a subscription failed or the session
    // went, until a sway answers again (nothing announces one).
    std::thread::spawn(move || loop {
        if let Some(sway) = super::sway::socket() {
            if let Ok(mut events) = ipc::subscribe(&sway, &["window", "workspace"]) {
                let focus = || {
                    ipc::request(&sway, ipc::GET_TREE, "")
                        .ok()
                        .and_then(|tree| focus_of(&tree))
                };
                if tx.send(Event::Focus(focus())).is_err() {
                    return;
                }
                while let Ok((kind, event)) = ipc::read_frame(&mut events) {
                    if moves_focus(kind, &event) && tx.send(Event::Focus(focus())).is_err() {
                        return;
                    }
                }
                // Lost with the session: say nothing of a window that may be gone.
                if tx.send(Event::Focus(None)).is_err() {
                    return;
                }
            }
        }
        std::thread::sleep(Duration::from_secs(5));
    });
}

enum Event {
    Focus(Option<Focus>),
    Read(&'static str, Option<Value>),
    /// A line of the watch: the network, the sound, the battery, a staged update.
    Status(Value),
    Clock(String),
    Click(Value),
}

/// The clock's text, `Fri 12:34`, in the machine's own time zone, and how many seconds are left of this minute. Asked of
/// libc, which reads the zone from /etc/localtime (tzset each time, so a zone changed by hand shows within the minute).
fn clock_now() -> (String, u64) {
    const DAYS: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    extern "C" {
        // POSIX's, in every libc ic links; the libc crate does not bind it.
        fn tzset();
    }
    // SAFETY: time, tzset and localtime_r write only into the struct handed them.
    let tm = unsafe {
        tzset();
        let now = libc::time(std::ptr::null_mut());
        let mut tm: libc::tm = std::mem::zeroed();
        if libc::localtime_r(&now, &mut tm).is_null() {
            return (String::new(), 60);
        }
        tm
    };
    clock_text(tm.tm_wday, tm.tm_hour, tm.tm_min, tm.tm_sec, &DAYS)
}

/// Pure: the text for a moment, and the seconds to the next minute.
fn clock_text(
    weekday: i32,
    hour: i32,
    minute: i32,
    second: i32,
    days: &[&str; 7],
) -> (String, u64) {
    let day = days
        .get(weekday.clamp(0, 6) as usize)
        .copied()
        .unwrap_or_default();
    let left = (60 - second.clamp(0, 59)) as u64;
    (format!("{day} {hour:02}:{minute:02}"), left)
}

fn poll(tx: mpsc::Sender<Event>, name: &'static str, args: &'static [&'static str], seconds: u64) {
    // allow(product-polling): the sandboxes' attention counts live in each sandbox's daemon, which pushes nothing to the
    // host; this runs only while the text bar is on screen (swaybar stops the status command while it is hidden, which
    // it is whenever the app draws the bar).
    std::thread::spawn(move || loop {
        let answer = std::env::current_exe().ok().and_then(|ic| {
            let mut command = Command::new(ic);
            command.args(args);
            let ran = intentic_bounded::capture(
                command,
                Duration::from_secs(20),
                intentic_bounded::Reach::Tree,
            )
            .ok()?;
            ran.success()
                .then(|| serde_json::from_str(&ran.stdout).ok())
                .flatten()
        });
        if tx.send(Event::Read(name, answer)).is_err() {
            break;
        }
        std::thread::sleep(Duration::from_secs(seconds));
    });
}

pub fn run() -> Result<()> {
    // stdout is swaybar's protocol: every human line (a source that cannot start) goes to stderr.
    crate::ui::send_human_to_stderr();
    let (tx, rx) = mpsc::channel();
    watch_focus(tx.clone());
    poll(
        tx.clone(),
        "attention",
        &["sandbox", "attention", "--json"],
        10,
    );
    let status_tx = tx.clone();
    std::thread::spawn(move || {
        let _ = super::watch::follow(|state| status_tx.send(Event::Status(state.clone())).is_ok());
    });
    let clock_tx = tx.clone();
    // allow(product-polling): a clock on screen; it wakes once a minute, as the minute turns, and starts nothing.
    std::thread::spawn(move || loop {
        let (clock, left) = clock_now();
        if clock_tx.send(Event::Clock(clock)).is_err() {
            break;
        }
        std::thread::sleep(Duration::from_secs(left));
    });
    std::thread::spawn(move || {
        for line in std::io::stdin()
            .lock()
            .lines()
            .map_while(std::result::Result::ok)
        {
            if let Ok(click) = serde_json::from_str(line.trim().trim_start_matches(',')) {
                if tx.send(Event::Click(click)).is_err() {
                    break;
                }
            }
        }
    });
    let mut out = std::io::stdout().lock();
    writeln!(out, "{{\"version\":1,\"click_events\":true}}\n[\n[]")?;
    out.flush()?;
    let mut snapshot = Snapshot::default();
    for event in rx {
        match event {
            Event::Focus(focus) => {
                if snapshot.focus == focus {
                    continue;
                }
                snapshot.focus = focus;
            }
            Event::Read("attention", value) => snapshot.attention = value,
            Event::Read(_, _) => {}
            Event::Status(state) => {
                let part = |key: &str| Some(state[key].clone()).filter(|part| !part.is_null());
                snapshot.network = part("network");
                snapshot.sound = part("sound");
                snapshot.power = part("power");
                snapshot.update_staged = state["updateStaged"] == true;
            }
            Event::Clock(value) => snapshot.clock = value,
            Event::Click(click) => {
                if click["button"] == 1 {
                    if let Some(link) = click["name"]
                        .as_str()
                        .and_then(|name| click_link(&snapshot, name))
                    {
                        let mut command = Command::new("xdg-open");
                        command.arg(link);
                        // Reap the launcher without delaying the status stream.
                        std::thread::spawn(move || {
                            let _ = intentic_bounded::capture(
                                command,
                                Duration::from_secs(10),
                                intentic_bounded::Reach::Tree,
                            );
                        });
                    }
                }
                continue;
            }
        }
        writeln!(out, ",{}", blocks(&snapshot))?;
        out.flush()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn json_answers_become_ordered_plain_blocks() {
        let snapshot = Snapshot {
            focus: None,
            attention: Some(json!({"needsYou":2,"working":3})),
            network: Some(json!({"connected":true,"kind":"wifi","name":"<Home>","signal":80})),
            sound: Some(json!({"volume":42,"muted":false,"output":null})),
            power: Some(json!({"battery":true,"percent":80,"charging":false})),
            update_staged: true,
            clock: "Fri 12:34".into(),
        };
        assert_eq!(
            blocks(&snapshot),
            json!([
                {"name":"attention","full_text":"2 need you","color":"#f2b86b","separator":false,"separator_block_width":20},
                {"name":"working","full_text":"3 working","color":"#a6a8b6","separator":false,"separator_block_width":20},
                {"name":"network","full_text":"<Home>","color":"#e6e6ef","separator":false,"separator_block_width":20},
                {"name":"sound","full_text":"Sound 42%","color":"#e6e6ef","separator":false,"separator_block_width":20},
                {"name":"power","full_text":"Battery 80%","color":"#e6e6ef","separator":false,"separator_block_width":20},
                {"name":"update","full_text":"Update ready","color":"#b6a0ff","separator":false,"separator_block_width":20},
                {"name":"clock","full_text":"Fri 12:34","color":"#e6e6ef","separator":false,"separator_block_width":20}
            ])
        );
    }

    #[test]
    fn zero_counts_and_missing_verbs_are_quiet() {
        let snapshot = Snapshot {
            attention: Some(json!({"needsYou":0,"working":0})),
            clock: "12:34".into(),
            ..Snapshot::default()
        };
        assert_eq!(
            blocks(&snapshot),
            json!([{ "name":"clock","full_text":"12:34","color":"#e6e6ef","separator":false,"separator_block_width":20 }])
        );
        let snapshot = Snapshot {
            network: Some(json!({"connected":false,"kind":"none","name":null})),
            sound: Some(json!({"volume":0,"muted":true})),
            power: Some(json!({"battery":false,"percent":null,"charging":null})),
            update_staged: false,
            ..snapshot
        };
        let texts: Vec<_> = blocks(&snapshot)
            .as_array()
            .unwrap()
            .iter()
            .map(|b| b["full_text"].clone())
            .collect();
        assert_eq!(
            texts,
            vec![json!("Offline"), json!("Muted"), json!("12:34")]
        );
    }

    #[test]
    fn numeric_volume_is_rounded_and_malformed_answers_are_absent() {
        let snapshot = Snapshot {
            sound: Some(json!({"volume":41.6,"muted":false})),
            update_staged: false,
            clock: "12:34".into(),
            ..Snapshot::default()
        };
        assert_eq!(
            blocks(&snapshot),
            json!([
                {"name":"sound","full_text":"Sound 42%","color":"#e6e6ef","separator":false,"separator_block_width":20},
                {"name":"clock","full_text":"12:34","color":"#e6e6ef","separator":false,"separator_block_width":20}
            ])
        );
        let malformed = Snapshot {
            focus: None,
            attention: Some(json!({"needsYou":"2","working":-1})),
            network: Some(json!({"connected":"yes"})),
            sound: Some(json!({"volume":null,"muted":true})),
            power: Some(json!({"battery":true,"percent":null,"charging":true})),
            update_staged: false,
            clock: "12:34".into(),
        };
        assert_eq!(
            blocks(&malformed),
            json!([{ "name":"clock","full_text":"12:34","color":"#e6e6ef","separator":false,"separator_block_width":20 }])
        );
    }

    #[test]
    fn a_battery_shows_only_when_there_is_one_and_says_whether_it_charges() {
        let texts = |power: Value| -> Vec<(Value, Value)> {
            let snapshot = Snapshot {
                power: Some(power),
                clock: "12:34".into(),
                ..Snapshot::default()
            };
            blocks(&snapshot)
                .as_array()
                .unwrap()
                .iter()
                .filter(|b| b["name"] == "power")
                .map(|b| (b["full_text"].clone(), b["color"].clone()))
                .collect()
        };
        assert_eq!(
            texts(json!({"battery":true,"percent":80,"charging":true})),
            vec![(json!("Charging 80%"), json!("#e6e6ef"))]
        );
        assert_eq!(
            texts(json!({"battery":true,"percent":9,"charging":false})),
            vec![(json!("Battery 9%"), json!("#f2b86b"))]
        );
        // Charging says nothing of a low level; a status that does not say whether it charges reads as on battery.
        assert_eq!(
            texts(json!({"battery":true,"percent":9,"charging":true})),
            vec![(json!("Charging 9%"), json!("#e6e6ef"))]
        );
        assert_eq!(
            texts(json!({"battery":true,"percent":50,"charging":null})),
            vec![(json!("Battery 50%"), json!("#e6e6ef"))]
        );
        assert_eq!(
            texts(json!({"battery":false,"percent":null,"charging":null})),
            vec![]
        );
        assert_eq!(
            texts(json!({"battery":"yes","percent":50,"charging":false})),
            vec![]
        );
        assert_eq!(
            texts(json!({"battery":true,"percent":"50","charging":false})),
            vec![]
        );
    }

    #[test]
    fn the_first_block_names_the_sandbox_whose_window_has_the_keyboard() {
        let first = |focus: Option<Focus>| {
            let snapshot = Snapshot {
                focus,
                clock: "12:34".into(),
                ..Snapshot::default()
            };
            blocks(&snapshot)[0].clone()
        };
        assert_eq!(
            first(Some(("work".into(), ipc::Tier::Ordinary))),
            json!({"name":"focus","full_text":"work's window","color":"#ffca68","separator":false,"separator_block_width":20})
        );
        assert_eq!(
            first(Some(("home".into(), ipc::Tier::Trusted)))["color"],
            "#e6e6ef"
        );
        assert_eq!(first(None)["name"], "clock");
    }

    #[test]
    fn the_focused_windows_owner_is_what_sway_attests_and_the_systems_own_windows_have_none() {
        let tree = |window: Value| json!({"type":"root","nodes":[{"type":"workspace","focused":false,"nodes":[window]}]});
        assert_eq!(
            focus_of(&tree(json!({"type":"con","pid":3,"focused":true,
                "sandbox_engine":"dev.intentic.trusted-sandbox","sandbox_app_id":"home","app_id":"browser"}))),
            Some(("home".into(), ipc::Tier::Trusted))
        );
        assert_eq!(
            focus_of(&tree(json!({"type":"con","pid":3,"focused":true,
                "sandbox_engine":"dev.intentic.sandbox","sandbox_app_id":"work"}))),
            Some(("work".into(), ipc::Tier::Ordinary))
        );
        // The app's own window, one that only calls itself a sandbox, one whose sandbox is not named, and none focused.
        for window in [
            json!({"type":"con","pid":3,"focused":true,"app_id":"intentic"}),
            json!({"type":"con","pid":3,"focused":true,"app_id":"dev.intentic.sandbox","title":"work"}),
            json!({"type":"con","pid":3,"focused":true,"sandbox_engine":"dev.intentic.sandbox","sandbox_app_id":"../x"}),
            json!({"type":"con","pid":3,"focused":false,"sandbox_engine":"dev.intentic.sandbox","sandbox_app_id":"work"}),
        ] {
            assert_eq!(focus_of(&tree(window.clone())), None, "{window}");
        }
        assert!(moves_focus(ipc::EVENT_WINDOW, &json!({"change":"focus"})));
        assert!(moves_focus(ipc::EVENT_WINDOW, &json!({"change":"close"})));
        assert!(!moves_focus(ipc::EVENT_WINDOW, &json!({"change":"title"})));
        assert!(moves_focus(
            ipc::EVENT_WORKSPACE,
            &json!({"change":"focus"})
        ));
        assert!(!moves_focus(
            ipc::EVENT_WORKSPACE,
            &json!({"change":"init"})
        ));
    }

    #[test]
    fn the_clock_reads_like_date_and_wakes_as_the_minute_turns() {
        let days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
        assert_eq!(clock_text(5, 9, 4, 0, &days), ("Fri 09:04".to_string(), 60));
        assert_eq!(
            clock_text(0, 23, 59, 59, &days),
            ("Sun 23:59".to_string(), 1)
        );
        // A leap second (60) or a weekday out of range is held to the edge, never a panic or a zero wait.
        assert_eq!(clock_text(9, 0, 0, 60, &days), ("Sat 00:00".to_string(), 1));
    }

    #[test]
    fn clicks_only_navigate_to_a_known_surface() {
        let snapshot = Snapshot {
            attention: Some(
                json!({"sandboxes":[{"needsYou":0,"platformId":"a"},{"needsYou":1,"platformId":null},{"needsYou":2,"platformId":"b_2"}]}),
            ),
            ..Snapshot::default()
        };
        assert_eq!(
            click_link(&snapshot, "attention"),
            Some("intentic://shell?open=sandbox&id=b_2&at=agents".into())
        );
        assert_eq!(
            click_link(&snapshot, "update"),
            Some("intentic://shell?open=device".into())
        );
        assert_eq!(
            click_link(&snapshot, "power"),
            Some("intentic://shell?open=device".into())
        );
        assert_eq!(click_link(&snapshot, "clock"), None);
        assert_eq!(click_link(&snapshot, "working"), None);
    }
}
