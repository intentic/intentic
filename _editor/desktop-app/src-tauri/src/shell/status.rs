//! THE SYSTEM'S STATUS, FOR THE BAR THE PAGE DRAWS (2026-11-29). On Intentic OS's screen the editor page draws the system
//! bar itself, and swaybar's text bar is only the fallback for when no page draws it (spaces.rs puts it away
//! at a page's first hello, kiosk-app docks it again when the app exits). The page cannot run `ic`, so this thread follows
//! for it what the text bar follows: the network, the sound, the battery and whether an OS update is staged, from one
//! `ic os watch --json` (_hosts/ic/src/os/watch.rs) started once and kept for as long as the app runs. ic prints the whole
//! state as it starts and a line each time it changes, reading each part again only on the system's own events, so an
//! idle machine starts nothing for the bar and a change shows at once. One that ends is started again, at once after a
//! long run and backing off while it keeps failing. _(2026-12-07) This thread ran `ic os network|sound|power status`
//! every 5 s, each spawning nmcli or wpctl (about 120k processes a day on a machine nobody touched), and `ic os status`,
//! which asks bootc through sudo, every 5 minutes; a change took up to 5 s to show._ It keeps the last reading and tells
//! the pages each time it changes: the workspace face (remote content with no IPC), every local window and the bar's own
//! panel (windows/os_panel.rs) alike, by a DOM event evaluated into the page ([`PAGE_EVENT`]). It tells them again
//! whenever the frame shows a face, and when a page that has just started listening asks (`intentic://shell?status=hello`,
//! setup_link.rs). Kiosk mode only (shell.rs).
//!
//! The pages that draw the bar also hear which of its panels is up ([`PANEL_EVENT`], 2026-12-06), so the bar lights that
//! panel's sign, and which sandbox owns the window that has the keyboard ([`FOCUS_EVENT`], 2026-12-07, followed in
//! spaces.rs), so the bar names it: a trusted sandbox's windows wear no title saying whose they are.

use std::io::{BufRead as _, BufReader};
use std::process::Stdio;
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::os::Image;
use crate::os_settings::{self, NetworkStatus, PowerStatus, SoundStatus};
use crate::setup_link::OsPanel;

/// The DOM event a page hears the reading as, on its `window`, with the reading as its `detail`.
const PAGE_EVENT: &str = "intentic-os-status";

/// The DOM event a page that draws the bar hears which panel is up as, `{ panel: "sound" }` or `{ panel: null }`.
const PANEL_EVENT: &str = "intentic-os-panel";

/// The DOM event a page that draws the bar hears the focused window's owner as: the contract's IntenticOsFocusSchema,
/// `{ sandbox: { slug, id, trusted } }` or `{ sandbox: null }`.
const FOCUS_EVENT: &str = "intentic-os-focus";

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

/// The sandbox that owns the window with the keyboard, as sway attests it: its slug here, its platform id where the app
/// knows one, and whether its owner trusts it with their own apps.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct FocusedSandbox {
    pub slug: String,
    pub id: Option<String>,
    pub trusted: bool,
}

/// The last owner told, None while the system's own window or none has the keyboard.
static FOCUS: Mutex<Option<FocusedSandbox>> = Mutex::new(None);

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

/// What a page is told of the focused window's owner. Pure.
fn focus_detail(focus: Option<&FocusedSandbox>) -> serde_json::Value {
    serde_json::json!({ "sandbox": focus })
}

/// The script that tells a page which sandbox owns the focused window. Pure.
fn focus_script(focus: Option<&FocusedSandbox>) -> String {
    event_script(FOCUS_EVENT, &focus_detail(focus))
}

/// Whether the page labelled `label` draws the system bar: the workspace face, every local window, and the browser's, whose
/// strip is one, never a floating panel (the workspace's page again, which draws no system bar). Pure.
fn draws_bar(label: &str) -> bool {
    label == crate::windows::WORKSPACE
        || crate::windows::unsaved::is_local_window(label)
        || label.starts_with(crate::browser::WINDOW)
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
    for page in app.webviews().into_values() {
        if draws_bar(page.label()) {
            let _ = page.eval(&script);
        }
    }
}

fn tell_focus_now(app: &AppHandle, focus: Option<&FocusedSandbox>) {
    let script = focus_script(focus);
    for page in app.webviews().into_values() {
        if draws_bar(page.label()) {
            let _ = page.eval(&script);
        }
    }
}

/// The focused window's owner, told to the pages that draw the bar when it changed (spaces.rs follows sway's events).
pub(crate) fn tell_focus(app: &AppHandle, focus: Option<FocusedSandbox>) {
    let mut last = FOCUS.lock().unwrap_or_else(PoisonError::into_inner);
    if *last == focus {
        return;
    }
    *last = focus;
    tell_focus_now(app, last.as_ref());
}

fn tell(app: &AppHandle, status: &OsStatus) {
    let script = page_script(status);
    for page in app.webviews().into_values() {
        if hears(page.label()) {
            let _ = page.eval(&script);
        }
    }
}

/// Tell every page the last reading again: the frame has shown a face, or a page asked. Nothing before the first reading
/// (and so nothing outside kiosk mode, where nothing reads). The focused window's owner too, once a sandbox's window has
/// had the keyboard: a page loaded since would otherwise name nobody until the keyboard moves.
pub fn push(app: &AppHandle) {
    if let Some(status) = last() {
        tell(app, &status);
    }
    let focus = FOCUS.lock().unwrap_or_else(PoisonError::into_inner).clone();
    if focus.is_some() {
        tell_focus_now(app, focus.as_ref());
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
    fn the_workspace_and_the_local_windows_hear_it_and_a_floating_panel_does_not() {
        assert!(hears(crate::windows::WORKSPACE));
        assert!(hears(crate::windows::HOME));
        assert!(hears(&format!("{}1", crate::local::FILES)));
        assert!(hears(&format!("{}1", crate::browser::WINDOW)));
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
        assert!(draws_bar(crate::windows::WORKSPACE));
        assert!(draws_bar(crate::windows::HOME));
        assert!(!draws_bar("floating-agents"));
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

    /// The bar reads the contract's IntenticOsFocusSchema: each of its golden examples is what this app sends.
    #[test]
    fn the_bar_hears_whose_window_has_the_keyboard_in_the_contracts_shape() {
        let golden: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../../_shared/sandbox-contract/golden/intentic-os.json"
        ))
        .unwrap();
        let examples = golden["focus"].as_array().unwrap();
        let home = FocusedSandbox {
            slug: "home".into(),
            id: Some("box-a".into()),
            trusted: true,
        };
        let work = FocusedSandbox {
            slug: "work".into(),
            id: None,
            trusted: false,
        };
        for (focus, example) in [Some(&home), Some(&work), None].into_iter().zip(examples) {
            assert_eq!(&focus_detail(focus), example);
        }
        assert!(focus_script(None).starts_with(
            "window.dispatchEvent(new CustomEvent('intentic-os-focus', { detail: {\"sandbox\":null}"
        ));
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
