//! A note in the person's Downloads, which somebody else can write in too: read, put in place and waited for.

use std::io::{self, Read, Write};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::OpenOptionsExt;
use std::path::Path;

const NOTE_BYTES: u64 = 512 * 1024;

/// The note `name` in `folder`; nothing where there is none, or something else by its name.
pub fn read(folder: &Path, name: &str) -> Option<Vec<u8>> {
    let file = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(folder.join(name))
        .ok()?;
    if !file.metadata().ok()?.is_file() {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(NOTE_BYTES + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 <= NOTE_BYTES).then_some(bytes)
}

/// Puts the note `name` in `folder`: a link by that name is replaced, and not written through.
pub fn write(folder: &Path, name: &str, bytes: &[u8]) -> io::Result<()> {
    let next = folder.join(format!("{name}.{}", uuid::Uuid::new_v4()));
    let written = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o644)
        .open(&next)
        .and_then(|mut file| file.write_all(bytes))
        .and_then(|()| std::fs::rename(&next, folder.join(name)));
    if written.is_err() {
        let _ = std::fs::remove_file(&next);
    }
    written
}

/// A descriptor with something to read each time a file gets its name in `folder`.
pub fn news_of(folder: &Path) -> io::Result<OwnedFd> {
    let folder = std::ffi::CString::new(folder.as_os_str().as_bytes())?;
    // SAFETY: takes a number and answers one.
    let news = unsafe { libc::inotify_init1(libc::IN_CLOEXEC) };
    if news < 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: a new descriptor, which nothing else holds.
    let news = unsafe { OwnedFd::from_raw_fd(news) };
    // SAFETY: a string that ends in a zero, alive for as long as the call.
    if unsafe { libc::inotify_add_watch(news.as_raw_fd(), folder.as_ptr(), libc::IN_MOVED_TO) } < 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(news)
}

/// Blocks until files got their names in the folder: which ones.
pub fn next(news: &OwnedFd) -> io::Result<Vec<Vec<u8>>> {
    let mut told = [0_u8; 8192];
    let read = loop {
        // SAFETY: as many bytes as there are, alive for as long as the call.
        let read = unsafe { libc::read(news.as_raw_fd(), told.as_mut_ptr().cast(), told.len()) };
        if let Ok(read) = usize::try_from(read) {
            break read;
        }
        let error = io::Error::last_os_error();
        // A signal of the app's own cuts the wait short, and it goes on.
        if error.kind() != io::ErrorKind::Interrupted {
            return Err(error);
        }
    };
    Ok(names_in(&told[..read]))
}

/// The names in what inotify wrote: after sixteen bytes, the last four of which say how long it is, each with zeros after it.
/// Pure.
fn names_in(mut told: &[u8]) -> Vec<Vec<u8>> {
    const HEAD: usize = 16;
    let mut names = Vec::new();
    while let Some((head, rest)) = told.split_at_checked(HEAD) {
        let long = u32::from_ne_bytes([head[12], head[13], head[14], head[15]]) as usize;
        let Some((name, after)) = rest.split_at_checked(long) else {
            break;
        };
        names.push(
            name.split(|byte| *byte == 0)
                .next()
                .unwrap_or_default()
                .to_vec(),
        );
        told = after;
    }
    names
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOTE: &str = ".note.json";

    fn folder() -> std::path::PathBuf {
        let folder = std::env::temp_dir().join(format!("notes-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&folder).unwrap();
        folder
    }

    #[test]
    fn a_note_is_neither_read_nor_written_through_a_link() {
        let folder = folder();
        let secret = folder.join("secret");
        std::fs::write(&secret, "s").unwrap();
        std::os::unix::fs::symlink(&secret, folder.join(NOTE)).unwrap();
        assert!(read(&folder, NOTE).is_none());
        write(&folder, NOTE, b"told").unwrap();
        assert_eq!(std::fs::read(&secret).unwrap(), b"s");
        assert_eq!(read(&folder, NOTE).unwrap(), b"told");
        assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 2);
        let long = usize::try_from(NOTE_BYTES).unwrap() + 1;
        std::fs::write(folder.join(NOTE), vec![b' '; long]).unwrap();
        assert!(read(&folder, NOTE).is_none());
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_note_is_heard_of_as_it_is_put_there() {
        let folder = folder();
        let news = news_of(&folder).unwrap();
        std::fs::write(folder.join("other"), "").unwrap();
        write(&folder, NOTE, b"1").unwrap();
        write(&folder, "b", b"2").unwrap();
        assert_eq!(next(&news).unwrap(), [NOTE.as_bytes(), b"b"]);
        std::fs::remove_dir_all(folder).unwrap();
    }
}
