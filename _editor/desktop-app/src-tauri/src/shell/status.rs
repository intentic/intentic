//! THE SYSTEM'S STATUS, FOR THE BAR THE PAGE DRAWS (2026-11-29). On Intentic OS's screen the editor page draws the system
//! bar and the dock itself, and swaybar's text bar is only the fallback for when no page draws it (spaces.rs puts it away
//! at a page's first hello, kiosk-app docks it again when the app exits). The page cannot run `ic`, so this thread reads for it what the text bar reads (`ic os bar`,
//! _hosts/ic/src/os/bar.rs): the network, the sound and the battery every few seconds, and whether an OS update is staged
//! every few minutes. It keeps the last reading and tells the pages each time it changes: the workspace face (remote
//! content with no IPC) and every local window alike, by a DOM event evaluated into the page ([`PAGE_EVENT`]). It tells them again whenever the frame shows a face, and when a page that has
//! just started listening asks (`intentic://shell?status=hello`, setup_link.rs). Kiosk mode only (shell.rs).

use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::os::Image;
use crate::os_settings::{self, NetworkStatus, PowerStatus, SoundStatus};

/// The DOM event a page hears the reading as, on its `window`, with the reading as its `detail`.
const PAGE_EVENT: &str = "intentic-os-status";

/// The network, the sound and the battery: what a person watches change.
const READ_EVERY: Duration = Duration::from_secs(5);
/// Whether an update is staged: `ic os status` asks bootc through sudo, seconds of work for news that comes once a day.
const UPDATE_EVERY: Duration = Duration::from_secs(5 * 60);

/// One reading. A part whose read failed is null; `updateStaged` is what the last read of it that answered said.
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

fn last() -> Option<OsStatus> {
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

/// The script that hands `status` to a page. JSON is a JavaScript literal, so nothing in it (a Wi-Fi network's name is
/// whatever its owner typed) can end the statement; the two line separators JSON leaves bare are escaped too. Pure.
fn page_script(status: &OsStatus) -> String {
    let detail = serde_json::to_string(status)
        .unwrap_or_else(|_| "null".to_string())
        .replace('\u{2028}', "\\u2028")
        .replace('\u{2029}', "\\u2029");
    format!("window.dispatchEvent(new CustomEvent('{PAGE_EVENT}', {{ detail: {detail} }}));")
}

/// Whether the page labelled `label` is told by the DOM event: the workspace face and every local window, never a floating
/// panel (the workspace's page again, which draws no system bar). Pure.
fn hears(label: &str) -> bool {
    label == crate::windows::WORKSPACE || crate::windows::unsaved::is_local_window(label)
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
/// (and so nothing outside kiosk mode, where nothing reads).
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

/// A part of the reading: None when its read failed, said once when it starts failing rather than every few seconds.
fn part<T>(what: &str, read: Result<Option<T>, String>, failing: &mut bool) -> Option<T> {
    match read {
        Ok(value) => {
            *failing = false;
            value
        }
        Err(error) => {
            if !std::mem::replace(failing, true) {
                eprintln!("intentic: the {what} could not be read for the system bar: {error}");
            }
            None
        }
    }
}

/// Which reads are failing now, so each is said once.
#[derive(Default)]
struct Failing {
    network: bool,
    sound: bool,
    power: bool,
    update: bool,
}

/// A read on a thread of its own, as it came back.
fn joined<T>(result: std::thread::Result<Result<Option<T>, String>>) -> Result<Option<T>, String> {
    result.unwrap_or_else(|_| Err("the read stopped short".to_string()))
}

/// The three quick reads, side by side: a sound server that hangs does not hold up the network's.
fn read_now(
    image: &Image,
    failing: &mut Failing,
) -> (
    Option<NetworkStatus>,
    Option<SoundStatus>,
    Option<PowerStatus>,
) {
    let (network, sound, power) = std::thread::scope(|scope| {
        let network = scope.spawn(|| os_settings::network_status(image));
        let sound = scope.spawn(|| os_settings::sound_status(image));
        let power = os_settings::power_status(image);
        (joined(network.join()), joined(sound.join()), power)
    });
    (
        part("network", network, &mut failing.network),
        part("sound", sound, &mut failing.sound),
        part("battery", power, &mut failing.power),
    )
}

/// Whether an OS update waits for the next boot: `staged` is an object in `ic os status --json` when one does.
fn update_staged(image: &Image) -> Result<bool, String> {
    Ok(crate::os::read_status(image)?.is_some_and(|status| status["staged"].is_object()))
}

/// Start reading (shell.rs, in kiosk mode). A read that fails leaves its part null and the loop going.
pub fn start(app: &AppHandle) {
    let app = app.clone();
    let spawned = std::thread::Builder::new()
        .name("os-status".into())
        .spawn(move || {
            let image = Image::installed();
            let mut failing = Failing::default();
            let mut staged = false;
            let mut staged_at: Option<Instant> = None;
            loop {
                let (network, sound, power) = read_now(&image, &mut failing);
                let mut reading = OsStatus {
                    network,
                    sound,
                    power,
                    update_staged: staged,
                };
                keep(&app, reading.clone());
                // After the quick reads, so the first reading does not wait on bootc. One that fails keeps what the
                // last one said: a staged update stays staged until the machine restarts.
                if staged_at.is_none_or(|at| at.elapsed() >= UPDATE_EVERY) {
                    staged_at = Some(Instant::now());
                    let read = update_staged(&image).map(Some);
                    if let Some(now) = part("update", read, &mut failing.update) {
                        staged = now;
                    }
                    reading.update_staged = staged;
                    keep(&app, reading);
                }
                std::thread::sleep(READ_EVERY);
            }
        });
    if let Err(error) = spawned {
        eprintln!("intentic: no thread to read the system's status: {error}");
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
        assert!(!hears("floating-agents"));
        assert!(!hears("frame"));
    }

    #[test]
    fn a_failed_read_is_null_and_the_loop_goes_on() {
        let mut failing = false;
        assert_eq!(part::<u8>("sound", Err("no".into()), &mut failing), None);
        assert!(failing);
        assert_eq!(part("sound", Ok(Some(4u8)), &mut failing), Some(4));
        assert!(!failing);
        assert_eq!(part::<u8>("sound", Ok(None), &mut failing), None);
    }
}
