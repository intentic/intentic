//! H.264 VIDEO, which is what most sites but YouTube send. A decoder of it takes a licence for each copy that goes out, so
//! the engine has none. Cisco pays the licence of its own, OpenH264, for each copy that goes from Cisco to the computer it
//! is used on, where whoever uses it can turn it off and is told whose it is (`openh264.txt`). So it is fetched from there,
//! by the name and the hash that the engine itself brings (`openh264.json` in its folder, the one it was checked with), and
//! the engine loads the file it is given the path of.
//!
//! The engine takes it up only as it starts. What comes later, or is turned off or on, holds from the next start.

use super::super::fetching::{brought, hash};
use super::super::Browser;
use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;
use tauri::{AppHandle, Manager};

/// What the engine finds it by.
pub(super) const LIBRARY: &str = "OPENH264_LIBRARY";

/// In an engine's folder: which one it was checked with, and what Cisco wants said with it.
const NAMED: &str = "openh264.json";
const WORDS: &str = "openh264.txt";

/// Among the files the app keeps, where the engine cannot write; and in there, that the person turned it off.
const FOLDER: &str = "openh264";
const OFF: &str = "off";

/// A new PC's network is chosen after the browser is up.
const AGAIN: Duration = Duration::from_secs(5);
const LONGEST: Duration = Duration::from_secs(600);

#[derive(Debug, Clone, PartialEq, Deserialize)]
struct Cisco {
    version: String,
    url: String,
    size: u64,
    sha256: String,
}

impl Cisco {
    fn file(&self) -> String {
        format!("libopenh264-{}.so", self.version)
    }
}

/// The run of an engine that can play with it.
#[derive(Debug, Clone)]
struct Run {
    cisco: Cisco,
    words: PathBuf,
    folder: PathBuf,
    has: bool,
}

impl Run {
    fn file(&self) -> PathBuf {
        self.folder.join(self.cisco.file())
    }
}

#[derive(Default)]
pub struct H264(Mutex<Option<Run>>);

impl H264 {
    fn run(&self) -> MutexGuard<'_, Option<Run>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shown {
    on: bool,
    /// It is on its way.
    comes: bool,
    /// It is as chosen once the browser was started again.
    restart: bool,
}

fn shown(on: bool, has: bool, is_there: bool) -> Shown {
    Shown {
        on,
        comes: on && !has && !is_there,
        restart: if on { is_there && !has } else { has },
    }
}

/// None where the engine that runs plays no H.264 whatever is there.
pub fn of(browser: &Browser) -> Option<Shown> {
    let run = browser.engine.h264.run().clone()?;
    Some(shown(is_on(&run.folder), run.has, run.file().is_file()))
}

fn is_on(folder: &Path) -> bool {
    !folder.join(OFF).exists()
}

fn named(engine: &Path) -> Option<Cisco> {
    serde_json::from_slice(&fs::read(engine.join(NAMED)).ok()?).ok()
}

fn run(app: &AppHandle, engine: &Path) -> Option<Run> {
    Some(Run {
        cisco: named(engine)?,
        words: engine.join(WORDS),
        folder: app.path().app_local_data_dir().ok()?.join(FOLDER),
        has: false,
    })
}

/// `engine` starts: the file it is to play with, if it is there and wanted. Fetched for the next start where it is not there.
pub(super) fn begins(app: &AppHandle, engine: &Path) -> Option<PathBuf> {
    let mut run = run(app, engine);
    let file = run.as_mut().and_then(|run| {
        run.has = is_on(&run.folder) && run.file().is_file();
        run.has.then(|| run.file())
    });
    if file.is_none() {
        ahead(app, engine);
    }
    let browser = app.state::<Browser>();
    *browser.engine.h264.run() = run;
    file
}

/// What the run that is on misses, where it is on its way.
pub(super) fn missed(app: &AppHandle) -> Option<PathBuf> {
    let browser = app.state::<Browser>();
    let run = browser.engine.h264.run();
    let run = run.as_ref()?;
    (!run.has && is_on(&run.folder)).then(|| run.file())
}

/// Turns it on or off.
pub fn choose(app: &AppHandle, on: bool) -> Result<(), String> {
    let browser = app.state::<Browser>();
    let run = browser.engine.h264.run().clone();
    let run = run.ok_or("This browser plays no H.264.")?;
    let off = run.folder.join(OFF);
    let made = if on {
        fs::remove_file(off).or_else(|error| match error.kind() {
            io::ErrorKind::NotFound => Ok(()),
            _ => Err(error),
        })
    } else {
        fs::create_dir_all(&run.folder).and_then(|()| fs::write(off, ""))
    };
    made.map_err(|error| format!("That could not be saved: {error}"))?;
    if on {
        bring(app, run);
    }
    told(app);
    Ok(())
}

/// What Cisco wants said with it, its licence among it.
pub fn words(browser: &Browser) -> Result<String, String> {
    let run = browser.engine.h264.run().clone();
    let run = run.ok_or("This browser plays no H.264.")?;
    fs::read_to_string(run.words).map_err(|error| error.to_string())
}

fn told(app: &AppHandle) {
    let labels: Vec<String> = app.state::<Browser>().hosts().keys().cloned().collect();
    for label in labels {
        super::super::tell(app, &label);
    }
}

/* FETCHING IT. */

/// `engine` will be started: has it there by then.
pub(super) fn ahead(app: &AppHandle, engine: &Path) {
    if let Some(run) = run(app, engine) {
        bring(app, run);
    }
}

fn bring(app: &AppHandle, run: Run) {
    static BRINGING: AtomicBool = AtomicBool::new(false);
    let is_wanted = move |run: &Run| is_on(&run.folder) && !run.file().is_file();
    // The one promises an app that asks the network for nothing by itself (lib.rs).
    let is_told_not_to = std::env::var_os("INTENTIC_DISABLE_UPDATE_CHECK").is_some();
    if is_told_not_to || !is_wanted(&run) || BRINGING.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut wait = AGAIN;
        // allow(product-polling): until the network is there and Cisco answers, less and less often, and no more once it came
        while is_wanted(&run) {
            match fetched(&run).await {
                Ok(()) => println!("intentic: Cisco's OpenH264 {} is here", run.cisco.version),
                Err(why) => {
                    eprintln!("intentic: Cisco's OpenH264 was not fetched: {why}");
                    tokio::time::sleep(wait).await;
                    wait = (wait * 2).min(LONGEST);
                }
            }
        }
        BRINGING.store(false, Ordering::SeqCst);
        told(&app);
    });
}

async fn fetched(run: &Run) -> Result<(), String> {
    fs::create_dir_all(&run.folder).map_err(|error| error.to_string())?;
    let part = run.folder.join(format!("{}.part", run.cisco.file()));
    brought(&run.cisco.url, run.cisco.size, &part, |_| true).await?;
    let run = run.clone();
    tauri::async_runtime::spawn_blocking(move || unpacked(&run, &part))
        .await
        .map_err(|error| error.to_string())?
}

/// Puts what is packed in `part` in its place, whole or not at all, and any before it out of the way.
fn unpacked(run: &Run, part: &Path) -> Result<(), String> {
    let said = |error: io::Error| error.to_string();
    if hash(part).map_err(said)? != run.cisco.sha256 {
        // Going on from it would come to the same.
        fs::remove_file(part).map_err(said)?;
        return Err("what came is not it".into());
    }
    let new = run.folder.join("new");
    let mut file = File::create(&new).map_err(said)?;
    let mut packed = bzip2::read::BzDecoder::new(File::open(part).map_err(said)?);
    io::copy(&mut packed, &mut file).map_err(said)?;
    file.sync_all().map_err(said)?;
    fs::rename(&new, run.file()).map_err(said)?;
    for entry in fs::read_dir(&run.folder).map_err(said)?.flatten() {
        let name = entry.file_name();
        if name != OFF && name != run.cisco.file().as_str() {
            let _ = fs::remove_file(entry.path());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn the_one_the_engine_brings_the_name_of_is_ciscos_own() {
        let said = include_str!("../../../../../browser-engine/openh264.json");
        let cisco: Cisco = serde_json::from_str(said).unwrap();
        assert!(cisco.url.starts_with("https://ciscobinary.openh264.org/"));
        assert!(cisco.url.contains(&cisco.version));
        let words = include_str!("../../../../../browser-engine/openh264.txt");
        assert!(words.contains("OpenH264 Video Codec provided by Cisco Systems, Inc."));
    }

    #[test]
    fn what_was_chosen_or_came_in_a_run_holds_from_the_next() {
        let is = |on, has, is_there| {
            let Shown { comes, restart, .. } = shown(on, has, is_there);
            (comes, restart)
        };
        assert_eq!(is(true, true, true), (false, false));
        assert_eq!(is(true, false, false), (true, false));
        assert_eq!(is(true, false, true), (false, true));
        assert_eq!(is(false, true, true), (false, true));
        assert_eq!(is(false, false, false), (false, false));
        // An older one is loaded still, and a newer engine's is on its way.
        assert_eq!(is(true, true, false), (false, false));
    }

    #[test]
    fn what_came_is_put_in_place_only_where_it_is_what_was_named() {
        let folder = std::env::temp_dir().join(format!("openh264-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        fs::create_dir_all(&folder).unwrap();
        let mut packed = bzip2::write::BzEncoder::new(Vec::new(), bzip2::Compression::fast());
        packed.write_all(b"a decoder").unwrap();
        let packed = packed.finish().unwrap();
        let part = folder.join("part");
        let mut run = Run {
            cisco: Cisco {
                version: "2.7.0".into(),
                url: String::new(),
                size: packed.len() as u64,
                sha256: "0".repeat(64),
            },
            words: PathBuf::new(),
            folder: folder.clone(),
            has: false,
        };
        fs::write(&part, &packed).unwrap();
        assert!(unpacked(&run, &part).is_err());
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 0, "nothing is left");

        fs::write(&part, &packed).unwrap();
        fs::write(folder.join("libopenh264-2.6.0.so"), "an older one").unwrap();
        fs::write(folder.join(OFF), "").unwrap();
        run.cisco.sha256 = hash(&part).unwrap();
        unpacked(&run, &part).unwrap();
        assert_eq!(fs::read(run.file()).unwrap(), b"a decoder");
        assert!(!is_on(&folder), "what the person chose stays");
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 2);
        fs::remove_dir_all(folder).unwrap();
    }
}
