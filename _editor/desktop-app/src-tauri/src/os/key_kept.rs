//! Waits for the recovery key's own screen to end: either somebody typed a group of the key back there, which the system
//! notes as a file (_hosts/os/base/disk/keys.blood), or they left it without, or it went away by itself. While it is on the
//! screen, another file stands for that (_hosts/os/base/control/serve.blood `ASIDE`). The kernel tells of both as they
//! come and go.

use std::ffi::CString;
use std::io;
use std::os::fd::{AsRawFd as _, FromRawFd as _, OwnedFd};
use std::os::unix::ffi::OsStrExt as _;
use std::path::Path;
use std::time::{Duration, Instant};

/// There once somebody typed a group of the key back.
pub const NOTE: &str = "/var/lib/os/recovery-key-kept";

/// There while the key's screen is in the session's place.
pub const ASIDE: &str = "/run/os/screen-aside";

/// Longer than anybody is at that screen: the system takes the key away after five minutes without a key pressed, and
/// whatever ends the screen takes `ASIDE` with it.
pub const SHOWN: Duration = Duration::from_secs(30 * 60);

/// Blocks until `note` is there, `aside` is not, or `within` is over. Whether the note is there.
pub fn wait_for(note: &Path, aside: &Path, within: Duration) -> io::Result<bool> {
    let until = Instant::now() + within;
    // Before the first look, so news that comes between the two is told of.
    let news = news_of(&[
        (note, libc::IN_CREATE | libc::IN_MOVED_TO),
        (aside, libc::IN_DELETE | libc::IN_MOVED_FROM),
    ])?;
    while !note.exists() && aside.exists() {
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Ok(false);
        }
        next(&news, left)?;
    }
    Ok(note.exists())
}

/// A descriptor with something to read each time something of `names` happens in the folder of each file.
fn news_of(files: &[(&Path, u32)]) -> io::Result<OwnedFd> {
    // SAFETY: takes a number and answers one.
    let news = unsafe { libc::inotify_init1(libc::IN_CLOEXEC | libc::IN_NONBLOCK) };
    if news < 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: a new descriptor, which nothing else holds.
    let news = unsafe { OwnedFd::from_raw_fd(news) };
    for (file, names) in files {
        let folder = file
            .parent()
            .ok_or_else(|| io::Error::from(io::ErrorKind::InvalidInput))?;
        let folder = CString::new(folder.as_os_str().as_bytes())?;
        // SAFETY: a string that ends in a zero, alive for as long as the call.
        if unsafe { libc::inotify_add_watch(news.as_raw_fd(), folder.as_ptr(), *names) } < 0 {
            return Err(io::Error::last_os_error());
        }
    }
    Ok(news)
}

/// Blocks until there is news or `left` is over, and takes in what there is: which file it was is looked up, not read here.
fn next(news: &OwnedFd, left: Duration) -> io::Result<()> {
    let mut asked = libc::pollfd {
        fd: news.as_raw_fd(),
        events: libc::POLLIN,
        revents: 0,
    };
    // Rounded up, so the last part of a millisecond is not spent going round.
    let left = libc::c_int::try_from(left.as_millis() + 1).unwrap_or(libc::c_int::MAX);
    // SAFETY: one entry, alive for as long as the call.
    let said = unsafe { libc::poll(&mut asked, 1, left) };
    if said < 0 {
        let error = io::Error::last_os_error();
        // A signal of the app's own cuts the wait short, and it goes on.
        return if error.kind() == io::ErrorKind::Interrupted {
            Ok(())
        } else {
            Err(error)
        };
    }
    if said > 0 {
        let mut told = [0_u8; 4096];
        // SAFETY: as many bytes as there are, alive for as long as the call. It does not block.
        unsafe { libc::read(news.as_raw_fd(), told.as_mut_ptr().cast(), told.len()) };
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folders(name: &str) -> (std::path::PathBuf, std::path::PathBuf, std::path::PathBuf) {
        let root =
            std::env::temp_dir().join(format!("intentic-key-kept-{name}-{}", std::process::id()));
        let (data, run) = (root.join("lib"), root.join("run"));
        std::fs::create_dir_all(&data).unwrap();
        std::fs::create_dir_all(&run).unwrap();
        (
            root,
            data.join("recovery-key-kept"),
            run.join("screen-aside"),
        )
    }

    #[test]
    fn it_hears_of_the_note_and_not_of_other_files() {
        let (root, note, aside) = folders("note");
        std::fs::write(&aside, "").unwrap();
        assert!(!wait_for(&note, &aside, Duration::from_millis(20)).unwrap());

        let (began, there) = (Instant::now(), note.clone());
        let writer = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(50));
            std::fs::write(there.with_extension("other"), "").unwrap();
            // The way the system writes it: beside its place, and then moved there.
            let next = there.with_extension("new");
            std::fs::write(&next, "").unwrap();
            std::fs::rename(next, there).unwrap();
        });
        assert!(wait_for(&note, &aside, Duration::from_secs(20)).unwrap());
        assert!(began.elapsed() < Duration::from_secs(10));
        writer.join().unwrap();

        // Kept before: nothing to wait for.
        assert!(wait_for(&note, &aside, Duration::ZERO).unwrap());
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn it_ends_when_the_screen_comes_back_without_the_note() {
        let (root, note, aside) = folders("aside");
        std::fs::write(&aside, "").unwrap();
        let (began, there) = (Instant::now(), aside.clone());
        let screen = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(50));
            std::fs::remove_file(there).unwrap();
        });
        assert!(!wait_for(&note, &aside, Duration::from_secs(20)).unwrap());
        assert!(began.elapsed() < Duration::from_secs(10));
        screen.join().unwrap();

        // Gone before: nothing to wait for either.
        assert!(!wait_for(&note, &aside, Duration::from_secs(20)).unwrap());
        assert!(began.elapsed() < Duration::from_secs(10));
        std::fs::remove_dir_all(&root).unwrap();
    }
}
