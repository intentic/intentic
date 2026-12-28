//! Waits for somebody to say, at the key's own screen, that they wrote the disk's recovery key down. The system notes that
//! as a file (_hosts/os/base/disk/keys.blood), and the kernel tells of a file as it appears.

use std::ffi::CString;
use std::io;
use std::os::fd::{AsRawFd as _, FromRawFd as _, OwnedFd};
use std::os::unix::ffi::OsStrExt as _;
use std::path::Path;
use std::time::{Duration, Instant};

/// There once somebody said so.
pub const NOTE: &str = "/var/lib/os/recovery-key-on-paper";

/// The system takes the key off the screen after this long by itself.
pub const SHOWN: Duration = Duration::from_secs(5 * 60);

/// Blocks until `note` is there, for as long as `within`. Whether it is.
pub fn wait_for(note: &Path, within: Duration) -> io::Result<bool> {
    let until = Instant::now() + within;
    let folder = note
        .parent()
        .ok_or_else(|| io::Error::from(io::ErrorKind::InvalidInput))?;
    // Before the first look, so a note that comes between the two is told of.
    let news = news_of(folder)?;
    while !note.exists() {
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Ok(false);
        }
        next(&news, left)?;
    }
    Ok(true)
}

/// A descriptor with something to read each time a file gets its name in `folder`.
fn news_of(folder: &Path) -> io::Result<OwnedFd> {
    let folder = CString::new(folder.as_os_str().as_bytes())?;
    // SAFETY: takes a number and answers one.
    let news = unsafe { libc::inotify_init1(libc::IN_CLOEXEC | libc::IN_NONBLOCK) };
    if news < 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: a new descriptor, which nothing else holds.
    let news = unsafe { OwnedFd::from_raw_fd(news) };
    let names = libc::IN_CREATE | libc::IN_MOVED_TO;
    // SAFETY: a string that ends in a zero, alive for as long as the call.
    if unsafe { libc::inotify_add_watch(news.as_raw_fd(), folder.as_ptr(), names) } < 0 {
        return Err(io::Error::last_os_error());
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

    #[test]
    fn it_hears_of_the_note_and_not_of_other_files() {
        let folder =
            std::env::temp_dir().join(format!("intentic-key-on-paper-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let note = folder.join("recovery-key-on-paper");
        assert!(!wait_for(&note, Duration::from_millis(20)).unwrap());

        let (began, there) = (Instant::now(), note.clone());
        let writer = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(50));
            std::fs::write(there.with_extension("other"), "").unwrap();
            // The way the system writes it: beside its place, and then moved there.
            let next = there.with_extension("new");
            std::fs::write(&next, "").unwrap();
            std::fs::rename(next, there).unwrap();
        });
        assert!(wait_for(&note, Duration::from_secs(20)).unwrap());
        assert!(began.elapsed() < Duration::from_secs(10));
        writer.join().unwrap();

        // Written down before: nothing to wait for.
        assert!(wait_for(&note, Duration::ZERO).unwrap());
        std::fs::remove_dir_all(&folder).unwrap();
    }
}
