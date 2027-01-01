//! VIDEO THAT STARTS WITH THE NEXT RUN. What plays protected video the engine fetches by itself (Google's Widevine; the
//! windows' program's decoder.rs), and what plays H.264 the app does (Cisco's OpenH264; openh264.rs). Both are taken up only
//! as the engine starts, so in the first run on a computer, and in no other, a site that has such a video is told there is
//! nothing to play it. In that run alone each page's documents say so when it happens, and once the files are there its tab
//! offers the restart.
//!
//! Sites ask for both for other reasons too, to know what kind of film to send or whose computer this is. One that has no
//! video, or whose video comes all the same, is left alone.

use super::super::view::View;
use super::super::{tell, Browser};
use super::{container, openh264, process, protocol};
use serde_json::json;
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager};

/// The engine writes it last (the windows' program's decoder.rs `THERE`).
const THERE: &str = "WidevineCdm/latest-component-updated-widevine-cdm";

/// How long a page's video has to come by another way.
const COMES: u32 = 3_000;

const LOOKS_EVERY: Duration = Duration::from_secs(5);

/// A run that began without one of them.
#[derive(Default)]
struct Without {
    /// What a document says it by.
    say: String,
    widevine: bool,
    h264: Option<PathBuf>,
    /// The tabs whose site was told there is none.
    tabs: HashSet<u32>,
    /// What was missing has come since.
    is_there: bool,
    /// Somebody looks for it.
    looked_for: bool,
    /// The person said not now, which holds for the run.
    put_off: bool,
}

#[derive(Default)]
pub struct Protected(Mutex<Option<Without>>);

impl Protected {
    fn with<T>(&self, work: impl FnOnce(&mut Without) -> T) -> Option<T> {
        let mut held = self
            .0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        held.as_mut().map(work)
    }
}

/// The window of tab `id` is drawn again.
fn show(app: &AppHandle, id: u32) {
    let label = app
        .state::<Browser>()
        .with_host_of(id, |label, _| label.to_string());
    if let Some(label) = label {
        tell(app, &label);
    }
}

/// Whether the engine has Widevine. On Intentic OS its folder is another account's, and the system is asked.
fn has_widevine(app: &AppHandle) -> bool {
    process::home(app).join(THERE).exists() || container::has_widevine()
}

/// A run begins, which openh264.rs knows of already.
pub fn begins(app: &AppHandle) {
    let widevine = !has_widevine(app);
    let h264 = openh264::missed(app);
    let without = (widevine || h264.is_some()).then(|| Without {
        say: format!("i{}", uuid::Uuid::new_v4().simple()),
        widevine,
        h264,
        ..Without::default()
    });
    let browser = app.state::<Browser>();
    let held = &browser.engine.protected.0;
    *held
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = without;
}

/// What a site asks for protected video with.
const ASKS_WIDEVINE: &str =
    "const own = globalThis.Navigator?.prototype.requestMediaKeySystemAccess;\n\
     if (own !== undefined) Navigator.prototype.requestMediaKeySystemAccess = { requestMediaKeySystemAccess(system, configurations) {\n\
     const asked = Reflect.apply(own, this, arguments);\n\
     if (system === 'com.widevine.alpha') asked.catch((error) => { if (error?.name === 'NotSupportedError') told(() => true); });\n\
     return asked; } }.requestMediaKeySystemAccess;\n";

/// What it asks for H.264 with, and what a video of a plain address does where it gets none. Many ask who show no video.
const ASKS_H264: &str =
    "const videos = () => document.querySelector('video') !== null;\n\
     const takes = globalThis.MediaSource?.isTypeSupported;\n\
     if (takes !== undefined) MediaSource.isTypeSupported = { isTypeSupported(type) {\n\
     const is = Reflect.apply(takes, this, arguments);\n\
     if (!is && /avc[13]\\./i.test(type)) told(videos);\n\
     return is; } }.isTypeSupported;\n\
     addEventListener('error', ({ target }) => { if (target instanceof HTMLMediaElement && target.error?.code === 4) told(videos); }, true);\n";

/// Twitch checks its formats in a worker. When none play, the video has no source and emits no error.
const TWITCH: &str = r"
    if (['twitch.tv', 'www.twitch.tv', 'm.twitch.tv', 'player.twitch.tv'].includes(location.hostname)) {
        const failed = () => document.querySelector('[data-a-target=player-overlay-content-gate]')?.textContent.includes('#4000');
        const check = () => {
            if (failed()) {
                watcher.disconnect();
                told(failed);
            }
        };
        const watcher = new MutationObserver(check);
        watcher.observe(document, { childList: true, subtree: true });
        check();
    }
";

/// What a document of a site's begins with. It is given what it says it by under the name `say` once the document is there
/// ([`hears`]): caught as it is put there, so the site finds nothing under it. Pure.
fn script(say: &str, widevine: bool, h264: bool) -> String {
    let asks = [(widevine, ASKS_WIDEVINE), (h264, ASKS_H264), (h264, TWITCH)];
    let asks: String = asks
        .into_iter()
        .filter_map(|(is_missed, asks)| is_missed.then_some(asks))
        .collect();
    format!(
        "(() => {{ let say;\n\
         Object.defineProperty(globalThis, '{say}', {{ set(given) {{ say = given; }} }});\n\
         const plays = () => [...document.querySelectorAll('video, audio')].some((one) => one.readyState > 0);\n\
         let waits = false;\n\
         const told = (matters) => {{ if (!waits) setTimeout(() => {{ waits = false; if (matters() && !plays()) say?.(''); }}, {COMES}); waits = true; }};\n\
         {asks}}})();"
    )
}

fn say(app: &AppHandle) -> Option<String> {
    let browser = app.state::<Browser>();
    browser.engine.protected.with(|without| without.say.clone())
}

/// Has the documents of `session` say it, in a run that is without.
pub fn begin(app: &AppHandle, id: u32, session: &str) {
    let browser = app.state::<Browser>();
    let source = browser
        .engine
        .protected
        .with(|without| script(&without.say, without.widevine, without.h264.is_some()));
    if let Some(source) = source {
        let given = json!({ "source": source, "runImmediately": true });
        let method = "Page.addScriptToEvaluateOnNewDocument";
        protocol::call(app, id, session, method, given);
    }
}

/// Hears the documents `session` has now. The engine forgets it with each page that comes from another site.
pub fn hears(app: &AppHandle, id: u32, session: &str) {
    if let Some(say) = say(app) {
        let given = json!({ "name": say });
        protocol::call(app, id, session, "Runtime.addBinding", given);
    }
}

/// Whether what tab `id` said by `name` is this.
pub fn heard(app: &AppHandle, id: u32, name: &str) -> bool {
    let browser = app.state::<Browser>();
    let looks = browser.engine.protected.with(|without| {
        if without.say != name {
            return None;
        }
        without.tabs.insert(id);
        let looks = !without.looked_for;
        without.looked_for = true;
        Some(looks)
    });
    match looks.flatten() {
        None => return false,
        Some(true) => look(app),
        Some(false) => show(app, id),
    }
    true
}

/// Waits for what was missing, and then shows the tabs that miss it.
fn look(app: &AppHandle) {
    let app = app.clone();
    let missing = app
        .state::<Browser>()
        .engine
        .protected
        .with(|without| (without.widevine, without.h264.clone()));
    let (widevine, h264) = missing.unwrap_or_default();
    let is_there = move |app: &AppHandle| {
        (!widevine || has_widevine(app)) && h264.iter().all(|file| file.exists())
    };
    tauri::async_runtime::spawn(async move {
        // allow(product-polling): the engine says nothing of what it fetched; only in the first run on a computer, once a site asked, and until it is there
        while !is_there(&app) {
            tokio::time::sleep(LOOKS_EVERY).await;
            if !super::is_running(&app) {
                return;
            }
        }
        let browser = app.state::<Browser>();
        let tabs = browser.engine.protected.with(|without| {
            without.is_there = true;
            without.tabs.clone()
        });
        for id in tabs.unwrap_or_default() {
            show(&app, id);
        }
    });
}

/// Whether tab `id` offers the restart.
pub fn waits(browser: &Browser, id: u32) -> bool {
    let waits =
        |without: &mut Without| without.is_there && !without.put_off && without.tabs.contains(&id);
    browser.engine.protected.with(waits).unwrap_or_default()
}

/// Tab `id` begins another document, or is gone.
pub fn moved(app: &AppHandle, id: u32) {
    let browser = app.state::<Browser>();
    browser
        .engine
        .protected
        .with(|without| without.tabs.remove(&id));
}

/// The person's answer: the browser starts again with its windows and their tabs, or none is offered in this run any more.
pub fn answered(page: &View, now: bool) -> Result<(), String> {
    let app = page.app_handle();
    let browser = app.state::<Browser>();
    if now {
        if browser.hosts().values().any(|host| host.private.is_some()) {
            return Err("Close your private window first: it does not come back.".into());
        }
        if browser.downloads().any_going() {
            return Err("A download is still on its way.".into());
        }
        process::again(app);
        return Ok(());
    }
    let tabs = browser.engine.protected.with(|without| {
        without.put_off = true;
        std::mem::take(&mut without.tabs)
    });
    for id in tabs.unwrap_or_default() {
        show(app, id);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_document_says_it_by_a_name_its_site_finds_nothing_under() {
        for (widevine, h264) in [(true, false), (false, true), (true, true)] {
            let script = script("i12ab", widevine, h264);
            assert_eq!(script.matches("i12ab").count(), 1);
            assert!(script.contains("defineProperty(globalThis, 'i12ab', { set(given)"));
            assert_eq!(script.matches('{').count(), script.matches('}').count());
            assert_eq!(script.contains("com.widevine.alpha"), widevine);
            assert_eq!(script.contains("avc[13]"), h264);
            assert_eq!(script.contains("#4000"), h264);
        }
    }

    #[test]
    fn it_is_offered_where_it_was_missed_once_it_is_there_and_until_it_is_put_off() {
        let run = Protected::default();
        assert_eq!(run.with(|_| ()), None);
        let run = Protected(Mutex::new(Some(Without::default())));
        let offered = |id: u32| {
            run.with(|without| without.is_there && !without.put_off && without.tabs.contains(&id))
        };
        run.with(|without| without.tabs.insert(4));
        assert_eq!(offered(4), Some(false));
        run.with(|without| without.is_there = true);
        assert_eq!((offered(4), offered(5)), (Some(true), Some(false)));
        run.with(|without| without.put_off = true);
        assert_eq!(offered(4), Some(false));
    }
}
