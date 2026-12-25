//! THE SYSTEM'S STATUS, FOR THE SIGNS ON THE STRIP (2026-11-29). On Intentic OS's screen the strip a page draws is the
//! system's bar, and swaybar's text bar is only the fallback for when no page draws it (places.rs puts it away
//! at a page's first hello, kiosk-app docks it again when the app exits). The page cannot run `ic`, so this thread follows
//! for it what the text bar follows: the network, the sound, the battery and whether an OS update is staged, from one
//! `ic os watch --json` (_hosts/ic/src/os/watch.rs) started once and kept for as long as the app runs. ic prints the whole
//! state as it starts and a line each time it changes, reading each part again only on the system's own events, so an
//! idle machine starts nothing for the bar and a change shows at once. One that ends is started again, at once after a
//! long run and backing off while it keeps failing. _(2026-12-07) This thread ran `ic os network|sound|power status`
//! every 5 s, each spawning nmcli or wpctl (about 120k processes a day on a machine nobody touched), and `ic os status`,
//! which asks bootc through sudo, every 5 minutes; a change took up to 5 s to show._ It keeps the last reading and tells
//! the pages each time it changes: those that draw the strip and the signs' own panel (windows/os_panel.rs) alike, by a DOM
//! event evaluated into the page ([`PAGE_EVENT`]). It tells them again when a page that has just started listening asks
//! (`intentic://shell?status=hello`, setup_link.rs). Kiosk mode only (shell.rs).
//!
//! The pages that draw the signs also hear which of their panels is up ([`PANEL_EVENT`], 2026-12-06), to light its sign.

use std::io::{BufRead as _, BufReader};
use std::process::Stdio;
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::AppHandle;

use crate::browser::view;
use crate::os::Image;
use crate::os_settings::{self, NetworkStatus, PowerStatus, SoundStatus};
use crate::setup_link::OsPanel;
use crate::windows::scripts::PageIn;

/// The DOM event a page hears the reading as, on its `window`, with the reading as its `detail`.
const PAGE_EVENT: &str = "intentic-os-status";

/// The DOM event a page that draws the bar hears which panel is up as, `{ panel: "sound" }` or `{ panel: null }`.
const PANEL_EVENT: &str = "intentic-os-panel";

/// What `ic os watch` is started as.
const WATCH_ARGS: [&str; 3] = ["os", "watch", "--json"];
/// A watch that ran at least this long was a healthy one: when it ends, the next starts at once.
const HEALTHY_RUN: Duration = Duration::from_secs(30);
/// The longest a watch that keeps failing waits before it is started again.
const LONGEST_RETRY: Duration = Duration::from_secs(60);
/// ic's exit code off Intentic OS: nothing to follow, ever.
const EXIT_NOT_OS: i32 = 3;

/// One reading. A part whose read failed is null.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OsStatus {
    pub network: Option<NetworkStatus>,
    pub sound: Option<SoundStatus>,
    pub power: Option<PowerStatus>,
    pub update_staged: bool,
}

/// The last reading, once there is one.
static LAST: Mutex<Option<OsStatus>> = Mutex::new(None);

/// The last reading, for the bar's panel to open on (windows/os_panel.rs).
pub(crate) fn last() -> Option<OsStatus> {
    LAST.lock().unwrap_or_else(PoisonError::into_inner).clone()
}

/// Keep `next` in `last`: true when it is news (the first reading, or one that differs). Pure.
fn replace(last: &mut Option<OsStatus>, next: OsStatus) -> bool {
    if last.as_ref() == Some(&next) {
        return false;
    }
    *last = Some(next);
    true
}

/// The script that dispatches `event` with `detail` to a page. JSON is a JavaScript literal, so nothing in it (a Wi-Fi
/// network's name is whatever its owner typed) can end the statement; the two line separators JSON leaves bare are
/// escaped too. Pure.
fn event_script(event: &str, detail: &impl Serialize) -> String {
    let detail = serde_json::to_string(detail)
        .unwrap_or_else(|_| "null".to_string())
        .replace('\u{2028}', "\\u2028")
        .replace('\u{2029}', "\\u2029");
    format!("window.dispatchEvent(new CustomEvent('{event}', {{ detail: {detail} }}));")
}

/// The script that hands `status` to a page. Pure.
fn page_script(status: &OsStatus) -> String {
    event_script(PAGE_EVENT, status)
}

/// The script that tells a page which of the bar's panels is up. Pure.
fn panel_script(panel: Option<OsPanel>) -> String {
    #[derive(Serialize)]
    struct Up {
        panel: Option<OsPanel>,
    }
    event_script(PANEL_EVENT, &Up { panel })
}

/// Whether the page labelled `label` draws the signs. Pure.
fn draws_bar(label: &str) -> bool {
    PageIn::of(label) == PageIn::Strip
}

/// Whether the page labelled `label` is told the reading: the pages that draw the bar, the bar's own panel, and the system
/// settings, which show the same network and sound. Pure.
fn hears(label: &str) -> bool {
    draws_bar(label)
        || label == crate::windows::os_panel::OS_PANEL
        || label == crate::windows::system_settings::SYSTEM_SETTINGS
}

/// Tell the pages that draw the bar which of its panels is up, or that none is (windows/os_panel.rs).
pub(crate) fn tell_panel(app: &AppHandle, panel: Option<OsPanel>) {
    let script = panel_script(panel);
    view::tell_all(app, draws_bar, &script);
}

fn tell(app: &AppHandle, status: &OsStatus) {
    let script = page_script(status);
    view::tell_all(app, hears, &script);
}

/// Tell every page the last reading again: one asked. Nothing before the first reading (and so nothing outside kiosk mode,
/// where nothing reads).
pub fn push(app: &AppHandle) {
    if let Some(status) = last() {
        tell(app, &status);
    }
}

/// A reading becomes the last one, and the pages hear it when it is news.
fn keep(app: &AppHandle, next: OsStatus) {
    let news = replace(
        &mut LAST.lock().unwrap_or_else(PoisonError::into_inner),
        next.clone(),
    );
    if news {
        tell(app, &next);
    }
}

/// One line of `ic os watch --json`, read as strictly as each verb's own answer: a part that is null, or not what its type
/// says, is null here; a line that is not JSON at all is none. Pure.
fn reading_of(line: &str) -> Option<OsStatus> {
    let line: serde_json::Value = serde_json::from_str(line).ok()?;
    line.is_object().then(|| OsStatus {
        network: os_settings::watched(&line["network"]),
        sound: os_settings::watched(&line["sound"]),
        power: os_settings::watched(&line["power"]),
        update_staged: line["updateStaged"] == true,
    })
}

/// How long to wait before starting the watch again: none after a healthy run, else twice the last wait, from one second
/// up to a minute. Pure.
fn retry_after(last: Duration, ran: Duration) -> Duration {
    if ran >= HEALTHY_RUN {
        Duration::ZERO
    } else {
        (last * 2).clamp(Duration::from_secs(1), LONGEST_RETRY)
    }
}

/// The watch dies with the app (on Linux; the shell runs nowhere else), so a restart of the app leaves none behind.
fn dies_with_app(command: &mut std::process::Command) {
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::process::CommandExt as _;
        // SAFETY: prctl is async-signal-safe and touches nothing of the parent's memory.
        unsafe {
            command.pre_exec(|| {
                if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM) != 0 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
    }
    #[cfg(not(target_os = "linux"))]
    let _ = command;
}

/// Run one watch to its end, handing each reading to `heard`. Its exit code, or Err when it would not start.
fn follow(
    mut command: std::process::Command,
    mut heard: impl FnMut(OsStatus),
) -> Result<Option<i32>, String> {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());
    dies_with_app(&mut command);
    let mut child = command
        .spawn()
        .map_err(|error| format!("ic os watch would not start: {error}"))?;
    if let Some(out) = child.stdout.take() {
        for line in BufReader::new(out).lines() {
            let Ok(line) = line else { break };
            if let Some(reading) = reading_of(&line) {
                heard(reading);
            }
        }
    }
    let _ = child.kill();
    Ok(child.wait().ok().and_then(|status| status.code()))
}

/// Start following (shell.rs, in kiosk mode): one watch, started again whenever it ends.
pub fn start(app: &AppHandle) {
    let app = app.clone();
    let spawned = std::thread::Builder::new()
        .name("os-status".into())
        .spawn(move || {
            let image = Image::installed();
            let mut wait = Duration::ZERO;
            // allow(product-polling): ic os watch reads on events and prints each change, so this thread only blocks on
            // its output; the sleep is the backoff before starting one that ended again (none after a healthy run, 1 s
            // doubling to a minute while it keeps failing). Nothing else would say ic can answer again.
            loop {
                let started = Instant::now();
                let ended = crate::os::ic_os_command(&image, &WATCH_ARGS)
                    .and_then(|command| follow(command, |reading| keep(&app, reading)));
                match ended {
                    Ok(Some(EXIT_NOT_OS)) => return,
                    Ok(code) => eprintln!(
                        "intentic: ic os watch ended ({}); the system bar keeps its last reading until it is back",
                        code.map_or("killed".to_string(), |code| format!("exit {code}"))
                    ),
                    Err(error) => eprintln!("intentic: {error}"),
                }
                wait = retry_after(wait, started.elapsed());
                std::thread::sleep(wait);
            }
        });
    if let Err(error) = spawned {
        eprintln!("intentic: no thread to follow the system's status: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::os_settings::NetworkKind;

    fn reading() -> OsStatus {
        OsStatus {
            network: Some(NetworkStatus {
                connected: true,
                kind: NetworkKind::Wifi,
                name: Some("Home Fiber".into()),
                signal: Some(72),
            }),
            sound: Some(SoundStatus {
                volume: 40,
                muted: false,
                output: None,
            }),
            power: Some(PowerStatus {
                battery: true,
                percent: Some(80),
                charging: Some(false),
            }),
            update_staged: true,
        }
    }

    /// The page reads exactly this shape (the web's shell bar): camelCase, every part present, a failed one null.
    #[test]
    fn a_reading_is_the_shape_the_page_reads() {
        assert_eq!(
            serde_json::to_value(reading()).unwrap(),
            serde_json::json!({
                "network": {"connected": true, "kind": "wifi", "name": "Home Fiber", "signal": 72},
                "sound": {"volume": 40, "muted": false, "output": null},
                "power": {"battery": true, "percent": 80, "charging": false},
                "updateStaged": true
            })
        );
        let failed = OsStatus {
            network: None,
            sound: None,
            power: None,
            update_staged: false,
        };
        assert_eq!(
            serde_json::to_value(failed).unwrap(),
            serde_json::json!({"network": null, "sound": null, "power": null, "updateStaged": false})
        );
    }

    #[test]
    fn only_news_is_told() {
        let mut last = None;
        assert!(replace(&mut last, reading()));
        assert!(!replace(&mut last, reading()));
        let mut muted = reading();
        muted.sound.as_mut().unwrap().muted = true;
        assert!(replace(&mut last, muted.clone()));
        assert_eq!(last, Some(muted));
    }

    /// A network's name is whatever its owner typed: it arrives as a string, however it is spelled.
    #[test]
    fn the_page_hears_one_event_whatever_a_name_says() {
        let mut named = reading();
        named.network.as_mut().unwrap().name = Some("x'); alert(1); (\"\u{2028}</script>".into());
        let script = page_script(&named);
        assert!(
            script.starts_with(
                "window.dispatchEvent(new CustomEvent('intentic-os-status', { detail: {\"network\":"
            ),
            "{script}"
        );
        assert!(script.ends_with("\"updateStaged\":true} }));"), "{script}");
        assert!(
            script.contains("\"name\":\"x'); alert(1); (\\\"\\u2028</script>\""),
            "{script}"
        );
        assert!(!script.contains('\u{2028}'));
    }

    #[test]
    fn the_pages_that_draw_the_strip_hear_it_and_no_other_window_does() {
        assert!(hears(crate::windows::HOME));
        assert!(hears(&format!("{}1", crate::browser::WINDOW)));
        assert!(!hears(crate::windows::WORKSPACE));
        assert!(!hears(&format!("{}1", crate::local::FILES)));
        assert!(!hears("floating-agents"));
        assert!(!hears("frame"));
    }

    /// The bar's own panel hears the reading too, and is not told which panel is up: only the pages that draw the bar
    /// light a sign.
    #[test]
    fn the_bars_panel_hears_the_reading_and_only_the_bar_hears_which_panel_is_up() {
        let panel = crate::windows::os_panel::OS_PANEL;
        assert!(hears(panel));
        assert!(!draws_bar(panel));
        assert!(draws_bar(crate::windows::HOME));
        let settings = crate::windows::system_settings::SYSTEM_SETTINGS;
        assert!(hears(settings));
        assert!(!draws_bar(settings));
    }

    /// The bar reads the panel's word, or null when none is up.
    #[test]
    fn the_bar_hears_which_panel_is_up() {
        assert_eq!(
            panel_script(Some(OsPanel::Sound)),
            "window.dispatchEvent(new CustomEvent('intentic-os-panel', { detail: {\"panel\":\"sound\"} }));"
        );
        assert_eq!(
            panel_script(None),
            "window.dispatchEvent(new CustomEvent('intentic-os-panel', { detail: {\"panel\":null} }));"
        );
    }

    /// What `ic os watch --json` prints is read part by part, as strictly as each verb's answer; the lock beside the
    /// bar's parts is none of the bar's.
    #[test]
    fn a_watch_line_is_read_part_by_part_and_a_bad_part_is_null() {
        let line = r#"{"network":{"connected":true,"kind":"wifi","name":"Home Fiber","signal":72},"sound":{"volume":40,"muted":false,"output":null},"power":{"battery":true,"percent":80,"charging":false},"updateStaged":true,"lock":{"enabled":true,"idleMinutes":5}}"#;
        assert_eq!(reading_of(line), Some(reading()));
        let odd = r#"{"network":{"connected":true,"kind":"wifi","name":"x","signal":180},"sound":null,"power":{"battery":"yes"},"updateStaged":"true"}"#;
        assert_eq!(
            reading_of(odd),
            Some(OsStatus {
                network: None,
                sound: None,
                power: None,
                update_staged: false,
            })
        );
        assert_eq!(reading_of("ic: warning"), None);
        assert_eq!(reading_of("[1]"), None);
    }

    #[test]
    fn a_watch_that_ran_long_starts_again_at_once_and_one_that_keeps_failing_backs_off() {
        assert_eq!(
            retry_after(Duration::from_secs(8), Duration::from_secs(600)),
            Duration::ZERO
        );
        let mut wait = Duration::ZERO;
        let waits: Vec<u64> = (0..8)
            .map(|_| {
                wait = retry_after(wait, Duration::from_millis(30));
                wait.as_secs()
            })
            .collect();
        assert_eq!(waits, vec![1, 2, 4, 8, 16, 32, 60, 60]);
    }

    /// One watch is one child: each line it prints is a reading, and its end is its exit code.
    #[cfg(unix)]
    #[test]
    fn a_watch_is_followed_line_by_line_to_its_end() {
        let mut command = std::process::Command::new("sh");
        command.args([
            "-c",
            r#"echo '{"network":null,"sound":{"volume":5,"muted":true,"output":"Speakers"},"power":null,"updateStaged":false}'; echo 'not json'; echo '{"network":null,"sound":null,"power":null,"updateStaged":true}'; exit 7"#,
        ]);
        let mut heard = Vec::new();
        let code = follow(command, |reading| heard.push(reading)).expect("sh runs");
        assert_eq!(code, Some(7));
        assert_eq!(heard.len(), 2);
        assert_eq!(heard[0].sound.as_ref().map(|sound| sound.volume), Some(5));
        assert!(heard[1].update_staged);
        let missing = std::process::Command::new("/nonexistent/ic");
        assert!(follow(missing, |_| {}).is_err());
    }
}
