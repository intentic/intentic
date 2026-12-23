use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};

use intentic_ic_client::Event;
use sha2::{Digest, Sha256};

use super::paths;
use super::pins;
use super::release;
use crate::fetch as http_fetch;

/// Where a fetch ahead of a setup is, the engine's or the image's (`ic image prefetch`), for the desktop app's bar.
pub fn say_prefetch(state: &str, done: u64, total: u64) {
    crate::ui::tell(&Event::Prefetch {
        state: state.to_string(),
        done,
        total,
    });
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FetchOutcome {
    Complete,
    /// Another process holds the cache lock.
    HeldByAnother,
}

fn lock_path(dir: &Path) -> PathBuf {
    dir.join("lock")
}

/// The cache's lock: an OS lock on the `lock` file, held for as long as this value lives and released by the OS
/// itself if the process dies (the image cache's pattern, image_cache.rs). Before 2026-10-09 the lock was the file's
/// existence, never removed, so every fetch after the first one on a PC reported the cache held by another; and on omen
/// the same day an ic that crashed mid-install would have left one behind for good.
pub struct CacheLock {
    _file: File,
}

fn lock_file(dir: &Path) -> Result<File, String> {
    paths::ensure_dir(dir)?;
    std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(lock_path(dir))
        .map_err(|error| format!("could not open the engine cache's lock: {error}"))
}

pub fn try_lock(dir: &Path) -> Result<Option<CacheLock>, String> {
    let file = lock_file(dir)?;
    match file.try_lock() {
        Ok(()) => Ok(Some(CacheLock { _file: file })),
        Err(std::fs::TryLockError::WouldBlock) => Ok(None),
        Err(std::fs::TryLockError::Error(error)) => {
            Err(format!("could not lock the engine cache: {error}"))
        }
    }
}

/// How long a fetch waits on another one before giving up: the engine is 95 MB.
const WAIT_FOR_OTHER: std::time::Duration = std::time::Duration::from_secs(30 * 60);

/// How often a wait on another fetch draws the bytes it has on disk.
const OTHER_PROGRESS_EVERY: std::time::Duration = std::time::Duration::from_secs(2);

/// Another process is fetching into the cache: wait for it to finish (its lock is released, which wakes this wait at
/// once), reporting the bytes on disk as it goes, then fetch whatever it left missing.
pub fn wait_for_other(progress: &mut dyn FnMut(u64, u64)) -> Result<(), String> {
    let dir = paths::cache_dir().ok_or("could not find this account's home folder.")?;
    let deadline = std::time::Instant::now() + WAIT_FOR_OTHER;
    let total = pins::prefetch_total_bytes();
    let gave_up = || {
        "another ic has been downloading the engine for half an hour; try again later.".to_string()
    };
    loop {
        if fetch_all(progress)? == FetchOutcome::Complete {
            return Ok(());
        }
        let file = lock_file(&dir)?;
        let mut look = || {
            let done = http_fetch::on_disk(&dir.join(pins::TARBALL_NAME))
                + http_fetch::on_disk(&dir.join(pins::cli_zip_name()))
                + http_fetch::on_disk(
                    &dir.join(pins::cached_name(pins::DOCKER_BUILDX_WINDOWS_URL)),
                );
            progress(done.min(total), total);
            std::time::Instant::now() < deadline
        };
        if !look() {
            return Err(gave_up());
        }
        // Let go again at once: fetch_all takes the lock itself, and finds whatever the other one left missing.
        match crate::util::lock_waiting(&file, OTHER_PROGRESS_EVERY, &mut look) {
            Ok(Some(_released)) => {}
            Ok(None) => return Err(gave_up()),
            Err(error) => return Err(format!("could not lock the engine cache: {error}")),
        }
    }
}

fn verify_sha256(path: &Path, want: &str) -> Result<(), String> {
    let mut file = File::open(path).map_err(|error| format!("{}: {error}", path.display()))?;
    let mut hasher = Sha256::new();
    // On the heap: a Windows main thread has a 1 MB stack, and a 1 MiB array on it overflowed it on the first real
    // install (omen, 2026-10-09).
    let mut buffer = vec![0u8; 1024 * 1024];
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|error| format!("{}: {error}", path.display()))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    let got: String = hasher
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    if got != want {
        return Err(format!(
            "sha256 mismatch for {}: got {got}, expected {want}",
            path.display()
        ));
    }
    Ok(())
}

/// A pinned file into the cache, checked against `sha256` before it counts: kept when it is already there and is the
/// pinned one, fetched (again) when it is not there or is not (a copy cut short, or one of another version under the
/// same name).
fn download_pinned(
    url: &str,
    into: &Path,
    sha256: &str,
    progress: &mut dyn FnMut(u64, u64),
) -> Result<(), String> {
    if into.exists() {
        if verify_sha256(into, sha256).is_ok() {
            return Ok(());
        }
        let _ = std::fs::remove_file(into);
    }
    fetch_checked(url, into, sha256, progress)
}

/// Fetch `into` (resuming a part an earlier run left) and check it against `sha256`. A file finished from a part that
/// was not a prefix of it (another version's bytes under the same name, or damaged ones) fails the check, and a resume
/// can only add to what the part holds, so it is fetched once more from nothing. A file that fails the check is never
/// left in the cache, where the next run would take it for the pinned one.
fn fetch_checked(
    url: &str,
    into: &Path,
    sha256: &str,
    progress: &mut dyn FnMut(u64, u64),
) -> Result<(), String> {
    let from_part = http_fetch::on_disk(into) > 0;
    fetch_resumed(url, into, progress)?;
    let Err(error) = verify_sha256(into, sha256) else {
        return Ok(());
    };
    let _ = std::fs::remove_file(into);
    if !from_part {
        return Err(error);
    }
    fetch_resumed(url, into, progress)?;
    verify_sha256(into, sha256).inspect_err(|_| {
        let _ = std::fs::remove_file(into);
    })
}

fn fetch_resumed(url: &str, into: &Path, progress: &mut dyn FnMut(u64, u64)) -> Result<(), String> {
    let agent = http_fetch::agent();
    let total_hint = http_fetch::on_disk(into);
    http_fetch::resumable(&agent, url, &[], into, true, &mut |done, total| {
        let total = if total > 0 {
            total
        } else {
            total_hint.max(done)
        };
        progress(done, total);
    })
}

/// The pinned Windows CLI's zip in the engine cache (fetched when it is not there yet): what an in-place update of an
/// engine installs, without the distro tarball a fresh install needs.
pub fn ensure_cli_zip() -> Result<PathBuf, String> {
    ensure_pinned(
        pins::DOCKER_CLI_URL,
        &pins::cli_zip_name(),
        pins::DOCKER_CLI_SHA256,
    )
}

/// The pinned buildx plugin for the Windows CLI in the engine cache (fetched when it is not there yet).
pub fn ensure_buildx_windows() -> Result<PathBuf, String> {
    ensure_pinned(
        pins::DOCKER_BUILDX_WINDOWS_URL,
        &pins::cached_name(pins::DOCKER_BUILDX_WINDOWS_URL),
        pins::DOCKER_BUILDX_WINDOWS_SHA256,
    )
}

/// A pinned download in the engine cache under `name`, checked against `sha256`: kept when it is the pinned file,
/// fetched again when it is not there or is not (a copy cut short, or one of another version under the same name).
pub fn ensure_pinned(url: &str, name: &str, sha256: &str) -> Result<PathBuf, String> {
    let dir = paths::cache_dir().ok_or("could not find this account's home folder.")?;
    paths::ensure_dir(&dir)?;
    let file = dir.join(name);
    download_pinned(url, &file, sha256, &mut |_, _| {})?;
    Ok(file)
}

/// The release this ic is of, whose assets go with it; `None` for a build from source, which has none unless
/// `IC_ENGINE_RELEASE_TAG` names one.
pub fn release() -> Option<String> {
    if crate::VERSION != "0.0.0" {
        return Some(crate::VERSION.to_string());
    }
    let tag = std::env::var("IC_ENGINE_RELEASE_TAG").ok()?;
    Some(tag.trim_start_matches('v').to_string()).filter(|tag| !tag.is_empty())
}

/// This ic's build of engined in the engine cache, fetched when it is not there yet. A copy that is there is checked
/// against the release's signed SHA256SUMS too (release.rs), before it goes into the engine.
pub fn ensure_engined(progress: &mut dyn FnMut(u64, u64)) -> Result<PathBuf, String> {
    let version = release().ok_or(
        "this ic was built from source, so no release of it has an engined. Build one (_hosts/ic/engine/daemon/build.sh) and name it with --from.",
    )?;
    let dir = paths::cache_dir().ok_or("could not find this account's home folder.")?;
    paths::ensure_dir(&dir)?;
    let asset = |name: &str| {
        format!("https://github.com/intentic/intentic/releases/download/v{version}/{name}")
    };
    // In a folder of their own: these are only believed for the run that fetched them.
    let work = tempfile::tempdir().map_err(|error| error.to_string())?;
    let text = |name: &str| {
        let file = work.path().join(name);
        fetch_resumed(&asset(name), &file, &mut |_, _| {})?;
        std::fs::read_to_string(&file).map_err(|error| format!("{name} of v{version}: {error}"))
    };
    let sums = text("SHA256SUMS")?;
    let want = release::digest_of(
        pins::ENGINED_NAME,
        &sums,
        &text("SHA256SUMS.sig")?,
        &version,
    )?;
    let file = dir.join(pins::ENGINED_NAME);
    download_pinned(&asset(pins::ENGINED_NAME), &file, &want, progress)?;
    Ok(file)
}

/// Fetch the distro tarball, the Windows docker CLI and its buildx plugin into the engine cache. Never prints; the
/// `ic engine fetch` command drives `intentic-prefetch:` lines from the progress callback.
pub fn fetch_all(progress: &mut dyn FnMut(u64, u64)) -> Result<FetchOutcome, String> {
    let dir = paths::cache_dir().ok_or("could not find this account's home folder.")?;
    paths::ensure_dir(&dir)?;
    let Some(_lock) = try_lock(&dir)? else {
        return Ok(FetchOutcome::HeldByAnother);
    };
    let tarball = dir.join(pins::TARBALL_NAME);
    let cli_zip = dir.join(pins::cli_zip_name());
    let total = pins::prefetch_total_bytes();
    let mut report = |done: u64, part_total: u64| {
        let whole = total.max(part_total);
        progress(done, whole);
    };
    // A tarball handed in (CI, a test PC) replaces whatever the cache holds: it is the build under test, and a cached
    // one from an earlier run would quietly test the old engine.
    if let Ok(local) = std::env::var("INTENTIC_ENGINE_TARBALL") {
        let local = PathBuf::from(local);
        if local.exists() {
            std::fs::copy(&local, &tarball)
                .map_err(|error| format!("could not copy {}: {error}", local.display()))?;
        }
    }
    if !tarball.exists() {
        let url = tarball_url();
        let sidecar = dir.join(format!("{}.sha256", pins::TARBALL_NAME));
        let want = match std::fs::read_to_string(&sidecar) {
            Ok(text) => text.split_whitespace().next().unwrap_or("").to_string(),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => String::new(),
            Err(error) => return Err(error.to_string()),
        };
        if want.is_empty() {
            fetch_resumed(&url, &tarball, &mut |d, t| report(d, t))?;
        } else {
            fetch_checked(&url, &tarball, &want, &mut |d, t| report(d, t))?;
        }
    }
    download_pinned(
        pins::DOCKER_CLI_URL,
        &cli_zip,
        pins::DOCKER_CLI_SHA256,
        &mut |d, t| report(d, t),
    )?;
    download_pinned(
        pins::DOCKER_BUILDX_WINDOWS_URL,
        &dir.join(pins::cached_name(pins::DOCKER_BUILDX_WINDOWS_URL)),
        pins::DOCKER_BUILDX_WINDOWS_SHA256,
        &mut |d, t| report(d, t),
    )?;
    Ok(FetchOutcome::Complete)
}

/// How long a download this build does not pin is kept: one a newer ic on this computer fetched for the install it is
/// about to do is not taken from it.
const SUPERSEDED_KEPT: std::time::Duration = std::time::Duration::from_secs(14 * 24 * 60 * 60);

/// Remove what engine updates left in the cache: each brings its own versions of the CLI, the daemon and buildx, about
/// 200 MB, under names of their own. Not while a fetch holds the cache. Answers the bytes given back, or in a dry run
/// about to be.
pub fn sweep(dry_run: bool) -> u64 {
    let Some(dir) = paths::cache_dir().filter(|dir| dir.is_dir()) else {
        return 0;
    };
    match try_lock(&dir) {
        Ok(Some(_lock)) => sweep_superseded(&dir, dry_run),
        _ => 0,
    }
}

fn sweep_superseded(dir: &Path, dry_run: bool) -> u64 {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| {
            let whole = http_fetch::whole_of(path);
            let name = whole.file_name().unwrap_or_default().to_string_lossy();
            name == pins::CLI_EXTRACT || pins::superseded(&name)
        })
        .filter(|path| crate::util::untouched_for(path).is_some_and(|age| age > SUPERSEDED_KEPT))
        .map(|path| crate::util::reclaim(&path, dry_run))
        .sum()
}

pub fn tarball_url() -> String {
    if let Ok(url) = std::env::var("INTENTIC_ENGINE_URL") {
        return url;
    }
    let tag = if crate::VERSION == "0.0.0" {
        std::env::var("IC_ENGINE_RELEASE_TAG").unwrap_or_else(|_| "latest".to_string())
    } else {
        format!("v{}", crate::VERSION)
    };
    format!(
        "https://github.com/intentic/intentic/releases/download/{tag}/{}",
        pins::TARBALL_NAME
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fetch as http_fetch;

    #[test]
    fn range_resume_matches_fetch_crate() {
        assert_eq!(
            http_fetch::resume_from(100, Some("\"abc\""), false),
            (100, Some("\"abc\"".to_string()))
        );
        assert_eq!(http_fetch::resume_from(100, None, true), (100, None));
        assert_eq!(http_fetch::resume_from(100, None, false), (0, None));
    }

    /// `path` as if last written `days` ago.
    fn aged(path: &Path, days: u64) {
        let at = std::time::SystemTime::now() - std::time::Duration::from_secs(days * 86_400);
        File::open(path).unwrap().set_modified(at).unwrap();
    }

    #[test]
    fn the_downloads_of_earlier_engines_go_and_the_pinned_ones_stay() {
        let dir = tempfile::tempdir().unwrap();
        let put = |name: &str, days: u64| {
            std::fs::write(dir.path().join(name), vec![0u8; 1000]).unwrap();
            aged(&dir.path().join(name), days);
        };
        let gone = [
            "docker-cli-29.5.0.zip",
            "docker-linux-29.5.0.tgz.part",
            "docker-linux-29.5.0.tgz.part.validator",
            "intentic-engine-1.1.0-x86_64.tar.gz",
        ];
        for name in gone {
            put(name, 15);
        }
        let kept = [
            pins::TARBALL_NAME.to_string(),
            pins::cli_zip_name(),
            "lock".to_string(),
            "something-else.zip".to_string(),
        ];
        for name in &kept {
            put(name, 400);
        }
        // A newer ic beside this one fetched it for the install it is on.
        put("docker-cli-99.0.0.zip", 1);
        let unpacked = dir.path().join(pins::CLI_EXTRACT);
        std::fs::create_dir_all(unpacked.join("docker")).unwrap();
        std::fs::write(unpacked.join("docker/docker.exe"), vec![0u8; 500]).unwrap();
        aged(&unpacked.join("docker"), 15);
        aged(&unpacked, 15);

        assert_eq!(sweep_superseded(dir.path(), true), 4500);
        assert!(dir.path().join(gone[0]).exists(), "a dry run only counts");
        assert_eq!(sweep_superseded(dir.path(), false), 4500);
        let mut left: Vec<String> = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().to_string())
            .collect();
        left.sort();
        let mut want = kept.to_vec();
        want.push("docker-cli-99.0.0.zip".to_string());
        want.sort();
        assert_eq!(left, want);
    }

    /// A server that honours Range for `body`, and the URL it serves it at.
    fn ranged(body: &[u8]) -> http_fetch::test_server::Server {
        use http_fetch::test_server::{serve, Conn};
        let served = body.to_vec();
        serve(move |conn: &mut Conn| match conn.range {
            Some(from) => {
                conn.partial(from, served.len());
                conn.send(&served[from..]);
            }
            None => {
                conn.head("200 OK", served.len(), "Accept-Ranges: bytes\r\n");
                conn.send(&served);
            }
        })
    }

    /* A part of another version under the same name resumes into a file that is neither: the digest catches it, and the
    file comes again whole rather than failing every run after. */
    #[test]
    fn a_resumed_file_that_fails_its_digest_is_fetched_again_from_nothing() {
        let body = http_fetch::test_server::body_of(80_000);
        let server = ranged(&body);
        let dir = tempfile::tempdir().unwrap();
        let into = dir.path().join("buildx.exe");
        std::fs::write(http_fetch::part_of(&into), vec![0xAAu8; 30_000]).unwrap();
        download_pinned(
            &server.url("buildx.exe"),
            &into,
            &crate::util::sha256_hex(&body),
            &mut |_, _| {},
        )
        .unwrap();
        assert_eq!(std::fs::read(&into).unwrap(), body);
        let requests = server.requests();
        assert_eq!(requests.len(), 2, "{requests:?}");
        assert!(
            requests[0].contains("range: bytes=30000-"),
            "{}",
            requests[0]
        );
        assert!(!requests[1].contains("range:"), "{}", requests[1]);
    }

    #[test]
    fn a_cached_file_that_is_not_the_pinned_one_is_replaced() {
        let body = http_fetch::test_server::body_of(10_000);
        let server = ranged(&body);
        let dir = tempfile::tempdir().unwrap();
        let into = dir.path().join("docker-cli.zip");
        std::fs::write(&into, b"an older version").unwrap();
        download_pinned(
            &server.url("cli.zip"),
            &into,
            &crate::util::sha256_hex(&body),
            &mut |_, _| {},
        )
        .unwrap();
        assert_eq!(std::fs::read(&into).unwrap(), body);
    }

    #[test]
    fn a_fresh_download_that_fails_its_digest_leaves_nothing_behind() {
        let body = http_fetch::test_server::body_of(10_000);
        let server = ranged(&body);
        let dir = tempfile::tempdir().unwrap();
        let into = dir.path().join("docker-cli.zip");
        let error = download_pinned(
            &server.url("cli.zip"),
            &into,
            &crate::util::sha256_hex(b"something else"),
            &mut |_, _| {},
        )
        .unwrap_err();
        assert!(error.contains("sha256 mismatch"), "{error}");
        assert!(!into.exists() && !http_fetch::part_of(&into).exists());
        assert_eq!(
            server.requests().len(),
            1,
            "a fresh copy is not asked for twice"
        );
    }
}
