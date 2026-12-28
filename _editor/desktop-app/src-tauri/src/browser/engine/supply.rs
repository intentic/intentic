//! THE ENGINE ITSELF, FETCHED (2026-12-25). The program the browser's windows are in comes with the app; the engine that
//! program runs on does not, being ten times the app's size and a new one about every week. Each version of the app names
//! the engine it was checked with (`engine.json` beside the program: its address, its size and its hash), and fetches it
//! in the background once the browser is opened, and after that whenever a version of the app names another.
//!
//! Until it is there the browser is drawn by the one before it, or by the system's engine.

use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Manager};

/// The program's folder among the app's own files, and the engines' among those the app keeps.
const FOLDER: &str = "browser-engine";
const PROGRAM: &str = "intentic-browser";
const NAMED: &str = "engine.json";

/// The folder of another engine, for whoever works on one.
const ELSEWHERE: &str = "INTENTIC_BROWSER_ENGINE";

/// Where the packages put the program, and the AppArmor profile they bring (linux/apparmor) names it.
const PROFILED: &str = "/usr/lib/Intentic/browser-engine/intentic-browser";

/// What every engine's folder has.
const LIBRARY: &str = "libcef.so";

/// How long a server may say nothing.
const SAYS_WITHIN: Duration = Duration::from_secs(60);

/// The program, and the engine to run it on.
pub struct Supply {
    pub program: PathBuf,
    pub engine: PathBuf,
}

/// The engine a version of the app was checked with.
#[derive(Debug, Clone, PartialEq, Deserialize)]
struct Named {
    name: String,
    chromium: String,
    url: String,
    sha256: String,
    size: u64,
}

fn program(app: &AppHandle) -> Option<PathBuf> {
    let program = app.path().resource_dir().ok()?.join(FOLDER).join(PROGRAM);
    program.is_file().then_some(program)
}

fn named(program: &Path) -> Option<Named> {
    let said = fs::read(program.with_file_name(NAMED)).ok()?;
    serde_json::from_slice(&said).ok()
}

/// Where the fetched ones are.
fn kept(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_local_data_dir().ok()?.join(FOLDER))
}

fn is_engine(folder: &Path) -> bool {
    folder.join(LIBRARY).is_file()
}

/// What to draw the browser with; none where the system's engine has to.
pub fn found(app: &AppHandle) -> Option<Supply> {
    let program = program(app)?;
    let engine = std::env::var_os(ELSEWHERE)
        .map(PathBuf::from)
        .filter(|engine| is_engine(engine))
        .or_else(|| usable(&kept(app)?, &named(&program)?))?;
    Some(Supply { program, engine })
}

/// The one named of those in `folder`, or until it is there the newest that `program` can run on as well: CEF's interface
/// is the same all through a major version, and the program is made for that one or a later.
fn usable(folder: &Path, named: &Named) -> Option<PathBuf> {
    let own = folder.join(&named.name);
    if is_engine(&own) {
        return Some(own);
    }
    let major = version(&named.chromium)?.first().copied();
    let mut others: Vec<(Vec<u32>, PathBuf)> = fs::read_dir(folder)
        .ok()?
        .flatten()
        .filter_map(|entry| Some((version_of(entry.file_name().to_str()?)?, entry.path())))
        .filter(|(version, path)| version.first().copied() == major && is_engine(path))
        .collect();
    others.sort();
    others.pop().map(|(_, path)| path)
}

fn version(said: &str) -> Option<Vec<u32>> {
    said.split('.').map(|part| part.parse().ok()).collect()
}

/// The Chromium of the engine called `name` (`browser-engine-156.0.8078.159-1a2b3c4d-linux64`). Pure.
fn version_of(name: &str) -> Option<Vec<u32>> {
    version(name.strip_prefix("browser-engine-")?.split('-').next()?)
}

/// `used` runs. Where it is the one this version of the app names, nothing goes back to those before it.
pub fn tidy(app: &AppHandle, used: &Path) {
    let folder = kept(app);
    let named = program(app).and_then(|program| named(&program));
    let (Some(folder), Some(named)) = (folder, named) else {
        return;
    };
    if used == folder.join(&named.name) {
        std::thread::spawn(move || only(&folder, &named.name));
    }
}

fn only(folder: &Path, name: &str) {
    for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
        let path = entry.path();
        if entry.file_name() != name {
            let _ = fs::remove_dir_all(&path).or_else(|_| fs::remove_file(&path));
        }
    }
}

/* FETCHING IT. */

/// One that was fetched before is kept at what the app names, whether or not the browser is opened today. So is what plays
/// H.264 with it.
pub fn renew(app: &AppHandle) {
    if let Some(supply) = found(app) {
        super::openh264::ahead(app, &supply.engine);
    }
    if kept(app).is_some_and(|folder| folder.is_dir()) {
        fetch(app);
    }
}

/// Fetches the engine this version of the app names, where it is not here yet and would be used. One that breaks off goes on
/// from there the next time this is asked: when a window of the browser's is opened, or the app is started.
pub fn fetch(app: &AppHandle) {
    static FETCHING: AtomicBool = AtomicBool::new(false);
    let Some((named, folder)) = wanted(app) else {
        return;
    };
    if FETCHING.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        // Nobody is waiting for it, so not at a price.
        if !crate::onboarding::metered() {
            match tauri::async_runtime::block_on(fetched(&named, &folder)) {
                Ok(()) => {
                    println!("intentic: the browser's engine is here: {}", named.name);
                    super::openh264::ahead(&app, &folder.join(&named.name));
                }
                Err(why) => eprintln!("intentic: the browser's engine was not fetched: {why}"),
            }
        }
        FETCHING.store(false, Ordering::SeqCst);
    });
}

fn wanted(app: &AppHandle) -> Option<(Named, PathBuf)> {
    // The second promises an app that asks the network for nothing by itself (lib.rs).
    let is_told_not_to = [ELSEWHERE, "INTENTIC_DISABLE_UPDATE_CHECK"]
        .iter()
        .any(|name| std::env::var_os(name).is_some());
    if is_told_not_to {
        return None;
    }
    let program = program(app)?;
    let (named, folder) = (named(&program)?, kept(app)?);
    let says = |name: &str| {
        let said = fs::read_to_string(Path::new("/proc/sys").join(name)).ok()?;
        said.trim().parse().ok()
    };
    let is_profiled = program == Path::new(PROFILED);
    (!is_engine(&folder.join(&named.name)) && may_sandbox(says, is_profiled))
        .then_some((named, folder))
}

/// Whether the engine can give each page its sandbox, without which it does not start. That is built of user namespaces,
/// which a system may allow nobody, or as Ubuntu does only a program that an AppArmor profile names: the packages' is, an
/// AppImage's is not. `says` is a setting of the kernel's, where it has that one. Pure.
fn may_sandbox(says: impl Fn(&str) -> Option<u32>, is_profiled: bool) -> bool {
    says("user/max_user_namespaces") != Some(0)
        && says("kernel/unprivileged_userns_clone") != Some(0)
        && (is_profiled || says("kernel/apparmor_restrict_unprivileged_userns") != Some(1))
}

async fn fetched(named: &Named, folder: &Path) -> Result<(), String> {
    let said = |error: io::Error| error.to_string();
    fs::create_dir_all(folder).map_err(said)?;
    let part = folder.join(format!("{}.part", named.name));
    brought(&named.url, named.size, &part).await?;
    let (named, folder) = (named.clone(), folder.to_path_buf());
    tauri::async_runtime::spawn_blocking(move || unpacked(&named, &part, &folder))
        .await
        .map_err(|error| error.to_string())?
}

/// Has the `size` bytes at `url` in `part`, going on from what is there of it.
pub(super) async fn brought(url: &str, size: u64, part: &Path) -> Result<(), String> {
    let length = || fs::metadata(part).map_or(0, |part| part.len());
    crate::tls::install_provider();
    let client = reqwest::Client::builder()
        .https_only(true)
        .connect_timeout(SAYS_WITHIN)
        .read_timeout(SAYS_WITHIN)
        .build()
        .map_err(|error| error.to_string())?;
    // As long as each time brings more of it.
    while length() < size {
        let had = length();
        let came = more(&client, (url, size), part, had).await;
        if length() <= had {
            return Err(came.err().unwrap_or_else(|| "nothing more came".into()));
        }
    }
    Ok(())
}

/// Adds to `part`, which has `had` bytes of the `size` there are, for as long as the server sends.
async fn more(
    client: &reqwest::Client,
    (url, size): (&str, u64),
    part: &Path,
    had: u64,
) -> Result<(), String> {
    let said = |error: reqwest::Error| error.to_string();
    let mut asked = client.get(url);
    if had > 0 {
        asked = asked.header(reqwest::header::RANGE, format!("bytes={had}-"));
    }
    let answer = asked.send().await.map_err(said)?;
    let mut answer = answer.error_for_status().map_err(said)?;
    let goes_on = answer.status() == reqwest::StatusCode::PARTIAL_CONTENT;
    let mut file = OpenOptions::new()
        .create(true)
        .write(true)
        .append(goes_on)
        .truncate(!goes_on)
        .open(part)
        .map_err(|error| error.to_string())?;
    let mut left = size.saturating_sub(if goes_on { had } else { 0 });
    while let Some(bytes) = answer.chunk().await.map_err(said)? {
        // What is too long is not it, whatever its hash would come to.
        left = left
            .checked_sub(bytes.len() as u64)
            .ok_or("more came than it has")?;
        file.write_all(&bytes).map_err(|error| error.to_string())?;
    }
    Ok(())
}

/// Puts the engine packed in `part` into `folder`, whole or not at all.
fn unpacked(named: &Named, part: &Path, folder: &Path) -> Result<(), String> {
    let said = |error: io::Error| error.to_string();
    if hash(part).map_err(said)? != named.sha256 {
        // Going on from it would come to the same.
        fs::remove_file(part).map_err(said)?;
        return Err("what came is not it".into());
    }
    let new = folder.join("new");
    let _ = fs::remove_dir_all(&new);
    let packed = BufReader::new(File::open(part).map_err(said)?);
    let packed =
        ruzstd::decoding::StreamingDecoder::new(packed).map_err(|error| error.to_string())?;
    tar::Archive::new(packed).unpack(&new).map_err(said)?;
    let made = new.join(&named.name);
    if !is_engine(&made) {
        return Err("there is no engine in it".into());
    }
    // On the disk before it has its name, or a computer that loses its power now has an engine of empty files.
    let _ = Command::new("sync").arg("-f").arg(&made).status();
    fs::rename(&made, folder.join(&named.name)).map_err(said)?;
    let _ = fs::remove_dir(&new);
    fs::remove_file(part).map_err(said)
}

pub(super) fn hash(file: &Path) -> io::Result<String> {
    let mut hashed = Sha256::new();
    let mut from = BufReader::with_capacity(1 << 20, File::open(file)?);
    loop {
        let bytes = io::BufRead::fill_buf(&mut from)?;
        if bytes.is_empty() {
            break;
        }
        hashed.update(bytes);
        let read = bytes.len();
        io::BufRead::consume(&mut from, read);
    }
    let digest = hashed.finalize();
    Ok(digest.iter().map(|byte| format!("{byte:02x}")).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    fn folder(name: &str) -> PathBuf {
        let folder = std::env::temp_dir().join(format!("engine-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        fs::create_dir_all(&folder).unwrap();
        folder
    }

    fn called(chromium: &str) -> Named {
        Named {
            name: format!("browser-engine-{chromium}-1a2b3c4d-linux64"),
            chromium: chromium.into(),
            url: String::new(),
            sha256: String::new(),
            size: 0,
        }
    }

    fn put(folder: &Path, chromium: &str) -> PathBuf {
        let engine = folder.join(called(chromium).name);
        fs::create_dir_all(&engine).unwrap();
        fs::write(engine.join(LIBRARY), chromium).unwrap();
        engine
    }

    #[test]
    fn until_the_engine_named_is_here_the_newest_the_program_runs_on_stands_in() {
        let at = folder("usable");
        let named = called("164.0.8300.100");
        assert_eq!(usable(&at, &named), None);
        put(&at, "156.0.8078.168");
        // The program was made for a later interface than that one has.
        assert_eq!(usable(&at, &named), None);
        put(&at, "164.0.8300.20");
        let newer = put(&at, "164.0.8300.99");
        fs::create_dir_all(at.join(called("164.0.8300.101").name)).unwrap();
        assert_eq!(usable(&at, &named), Some(newer));
        let own = put(&at, "164.0.8300.100");
        put(&at, "164.0.8300.120");
        assert_eq!(usable(&at, &named), Some(own.clone()));

        fs::write(at.join("browser-engine-1.part"), "").unwrap();
        only(&at, &named.name);
        let left: Vec<PathBuf> = fs::read_dir(&at)
            .unwrap()
            .map(|e| e.unwrap().path())
            .collect();
        assert_eq!(left, [own]);
        fs::remove_dir_all(at).unwrap();
    }

    #[test]
    fn none_is_fetched_that_could_give_its_pages_no_sandbox() {
        let may = |set: &[(&str, u32)], is_profiled| {
            may_sandbox(
                |name| Some(set.iter().find(|(set, _)| *set == name)?.1),
                is_profiled,
            )
        };
        let ubuntu = [("kernel/apparmor_restrict_unprivileged_userns", 1)];
        assert!(may(&[], false));
        assert!(may(&ubuntu, true));
        assert!(!may(&ubuntu, false));
        assert!(may(
            &[("kernel/apparmor_restrict_unprivileged_userns", 0)],
            false
        ));
        assert!(!may(&[("user/max_user_namespaces", 0)], true));
        assert!(!may(&[("kernel/unprivileged_userns_clone", 0)], true));
    }

    /// An engine of one small file, packed as build.sh packs them.
    fn packed(name: &str) -> Vec<u8> {
        let mut archive = tar::Builder::new(Vec::new());
        let mut header = tar::Header::new_gnu();
        header.set_size(3);
        header.set_mode(0o755);
        archive
            .append_data(&mut header, format!("{name}/{LIBRARY}"), &b"cef"[..])
            .unwrap();
        let bytes = archive.into_inner().unwrap();
        let level = ruzstd::encoding::CompressionLevel::Fastest;
        ruzstd::encoding::compress_to_vec(&bytes[..], level)
    }

    #[test]
    fn what_came_is_unpacked_only_where_it_is_what_was_named() {
        let at = folder("unpacked");
        let mut named = called("156.0.8078.159");
        let part = at.join("part");
        fs::write(&part, packed(&named.name)).unwrap();
        named.sha256 = "0".repeat(64);
        assert!(unpacked(&named, &part, &at).is_err());
        assert_eq!(fs::read_dir(&at).unwrap().count(), 0, "nothing is left");

        fs::write(&part, packed(&named.name)).unwrap();
        named.sha256 = hash(&part).unwrap();
        // What a run that ended half way through left.
        fs::create_dir_all(at.join("new/half")).unwrap();
        unpacked(&named, &part, &at).unwrap();
        assert_eq!(usable(&at, &named), Some(at.join(&named.name)));
        assert_eq!(fs::read_dir(&at).unwrap().count(), 1);
        fs::remove_dir_all(at).unwrap();
    }

    /// A server that sends `bytes` from where it is asked to, `most` of them each time, and what was asked.
    fn server(bytes: Vec<u8>, most: usize) -> (String, std::sync::mpsc::Receiver<Option<usize>>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}/engine", listener.local_addr().unwrap());
        let (tell, told) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let mut asked = [0; 4096];
                let read = stream.read(&mut asked).unwrap();
                let asked = String::from_utf8_lossy(&asked[..read]).to_lowercase();
                let from: Option<usize> = asked
                    .split("range: bytes=")
                    .nth(1)
                    .and_then(|range| range.split('-').next()?.parse().ok());
                let _ = tell.send(from);
                let rest = &bytes[from.unwrap_or(0)..];
                let status = if from.is_some() {
                    "206 Partial Content"
                } else {
                    "200 OK"
                };
                let head = format!(
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    rest.len()
                );
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(&rest[..most.min(rest.len())]);
            }
        });
        (address, told)
    }

    #[test]
    fn a_line_that_breaks_goes_on_from_where_it_did() {
        let at = folder("more");
        let part = at.join("part");
        let (url, told) = server(vec![7; 1000], 400);
        crate::tls::install_provider();
        let client = reqwest::Client::new();
        let length = || fs::metadata(&part).map_or(0, |part| part.len());
        for had in [0, 400, 800] {
            assert_eq!(length(), had);
            let _ = tauri::async_runtime::block_on(more(&client, (&url, 1000), &part, had));
        }
        assert_eq!(fs::read(&part).unwrap(), [7; 1000]);
        let asked: Vec<Option<usize>> = told.try_iter().collect();
        assert_eq!(asked, [None, Some(400), Some(800)]);

        let came = tauri::async_runtime::block_on(more(&client, (&url, 10), &part, 0));
        assert_eq!(came, Err("more came than it has".to_string()));
        fs::remove_dir_all(at).unwrap();
    }
}
