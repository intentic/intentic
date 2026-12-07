//! Changes to one file, told by the system as they happen: inotify on Linux, `ReadDirectoryChangesW` on Windows. The
//! file's directory is watched rather than the file, so a file replaced by rename (how the machine agent writes
//! remoted.json) is seen as surely as one written in place, and one removed and written again too.
//!
//! On Linux only a write closed and a name moved into place wake the watcher (never each `write`), so the other files
//! beside it (the agent's log, appended to all day) cost nothing. Windows has no such filter: a write to another file in
//! the directory wakes its thread, which looks at the name and goes back to waiting.

use std::io;
use std::path::Path;

/// A watch on one file's directory, for changes to that file.
pub struct FileChanges {
    inner: imp::Watch,
}

impl FileChanges {
    /// Watches `path`'s directory for changes to `path`. An error when the system gives no watch: no such directory,
    /// inotify's limits reached, a platform without one.
    pub fn new(path: &Path) -> io::Result<FileChanges> {
        let dir = path
            .parent()
            .filter(|dir| !dir.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        let name = path
            .file_name()
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "no file name"))?;
        Ok(FileChanges {
            inner: imp::Watch::new(dir, name)?,
        })
    }

    /// Resolves at the next change to the file, or when changes may have been missed (the system's queue overflowed),
    /// so the caller reads it again either way. An error once the watch ended (its directory removed or moved).
    pub async fn changed(&mut self) -> io::Result<()> {
        self.inner.changed().await
    }
}

#[cfg(target_os = "linux")]
mod imp {
    use std::ffi::{CString, OsStr, OsString};
    use std::io;
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
    use std::os::unix::ffi::OsStrExt;
    use std::path::Path;

    use tokio::io::Interest;
    use tokio::io::unix::AsyncFd;

    // What wakes the watcher: a write closed, a name moved in or out, a name removed; and the directory itself going.
    const MASK: u32 = libc::IN_CLOSE_WRITE
        | libc::IN_MOVED_TO
        | libc::IN_MOVED_FROM
        | libc::IN_DELETE
        | libc::IN_DELETE_SELF
        | libc::IN_MOVE_SELF
        | libc::IN_ONLYDIR;

    const HEADER: usize = std::mem::size_of::<libc::inotify_event>();

    pub struct Watch {
        fd: AsyncFd<OwnedFd>,
        name: OsString,
        buffer: Vec<u8>,
        ended: bool,
    }

    impl Watch {
        pub fn new(dir: &Path, name: &OsStr) -> io::Result<Watch> {
            // SAFETY: no pointers; the descriptor is checked before it is owned.
            let raw = unsafe { libc::inotify_init1(libc::IN_NONBLOCK | libc::IN_CLOEXEC) };
            if raw < 0 {
                return Err(io::Error::last_os_error());
            }
            // SAFETY: a descriptor inotify_init1 just returned, owned by nothing else.
            let fd = unsafe { OwnedFd::from_raw_fd(raw) };
            let dir = CString::new(dir.as_os_str().as_bytes())
                .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "a NUL in the path"))?;
            // SAFETY: the inotify descriptor above and a NUL-terminated path that outlives the call.
            if unsafe { libc::inotify_add_watch(fd.as_raw_fd(), dir.as_ptr(), MASK) } < 0 {
                return Err(io::Error::last_os_error());
            }
            // SAFETY: the AsyncFd owns the descriptor for its whole life, and an OwnedFd always answers the same one.
            let fd = unsafe { AsyncFd::register_with_interest(fd, Interest::READABLE) }
                .map_err(|e| io::Error::other(e.to_string()))?;
            Ok(Watch {
                fd,
                name: name.to_owned(),
                buffer: vec![0; 64 * (HEADER + 256)],
                ended: false,
            })
        }

        pub async fn changed(&mut self) -> io::Result<()> {
            loop {
                if self.ended {
                    return Err(io::Error::other("the watched directory went away"));
                }
                let mut ready = self.fd.readable().await?;
                let buffer = &mut self.buffer;
                let read = ready.try_io(|fd| {
                    // SAFETY: reading into a buffer of the length given.
                    let n = unsafe {
                        libc::read(fd.as_raw_fd(), buffer.as_mut_ptr().cast(), buffer.len())
                    };
                    if n < 0 {
                        Err(io::Error::last_os_error())
                    } else {
                        Ok(n as usize)
                    }
                });
                let n = match read {
                    Ok(Ok(n)) => n,
                    Ok(Err(e)) if e.kind() == io::ErrorKind::Interrupted => continue,
                    Ok(Err(e)) => return Err(e),
                    // Not readable after all: wait again.
                    Err(_) => continue,
                };
                let seen = events(&self.buffer[..n], &self.name);
                self.ended = seen.ended;
                if seen.changed {
                    return Ok(());
                }
            }
        }
    }

    /// What one read of inotify's queue says.
    #[derive(Debug, Default, PartialEq, Eq)]
    pub(super) struct Seen {
        /// The file changed (or the queue overflowed, so it may have).
        pub changed: bool,
        /// The watch ended: the directory was removed or moved.
        pub ended: bool,
    }

    /// Reads the `inotify_event` records in `bytes`, each a header and its NUL-padded name.
    pub(super) fn events(bytes: &[u8], name: &OsStr) -> Seen {
        let mut seen = Seen::default();
        let mut at = 0;
        while at + HEADER <= bytes.len() {
            // SAFETY: a whole header lies at `at`, read unaligned.
            let event: libc::inotify_event =
                unsafe { std::ptr::read_unaligned(bytes[at..].as_ptr().cast()) };
            let start = at + HEADER;
            let end = (start + event.len as usize).min(bytes.len());
            let raw = &bytes[start..end];
            let named = &raw[..raw.iter().position(|b| *b == 0).unwrap_or(raw.len())];
            if event.mask & libc::IN_Q_OVERFLOW != 0 {
                seen.changed = true;
            }
            if event.mask & (libc::IN_DELETE_SELF | libc::IN_MOVE_SELF | libc::IN_IGNORED) != 0 {
                seen.ended = true;
            }
            if !named.is_empty() && named == name.as_bytes() {
                seen.changed = true;
            }
            at = end;
        }
        seen
    }
}

#[cfg(windows)]
mod imp {
    use std::ffi::{OsStr, OsString};
    use std::io;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;

    use tokio::sync::mpsc;
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::Storage::FileSystem::{
        CreateFileW, FILE_FLAG_BACKUP_SEMANTICS, FILE_LIST_DIRECTORY, FILE_NOTIFY_CHANGE_FILE_NAME,
        FILE_NOTIFY_CHANGE_LAST_WRITE, FILE_NOTIFY_CHANGE_SIZE, FILE_NOTIFY_INFORMATION,
        FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING, ReadDirectoryChangesW,
    };
    use windows::core::PCWSTR;

    pub struct Watch {
        changes: mpsc::Receiver<io::Result<()>>,
    }

    /// The directory's handle, moved to the thread that waits on it (a HANDLE is not Send).
    struct Directory(HANDLE);

    // SAFETY: the handle is used by the one thread it is moved to, which closes it.
    unsafe impl Send for Directory {}

    impl Watch {
        pub fn new(dir: &Path, name: &OsStr) -> io::Result<Watch> {
            let wide: Vec<u16> = dir.as_os_str().encode_wide().chain([0]).collect();
            // SAFETY: a NUL-terminated path that outlives the call; the handle is closed by the thread below.
            let handle = unsafe {
                CreateFileW(
                    PCWSTR(wide.as_ptr()),
                    FILE_LIST_DIRECTORY.0,
                    FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                    None,
                    OPEN_EXISTING,
                    FILE_FLAG_BACKUP_SEMANTICS,
                    None,
                )
            }
            .map_err(|e| io::Error::from_raw_os_error(e.code().0 & 0xffff))?;
            let directory = Directory(handle);
            let name = name.to_owned();
            let (tell, changes) = mpsc::channel(1);
            std::thread::Builder::new()
                .name("config-watch".into())
                .spawn(move || follow(directory, &name, &tell))?;
            Ok(Watch { changes })
        }

        pub async fn changed(&mut self) -> io::Result<()> {
            match self.changes.recv().await {
                Some(changed) => changed,
                None => Err(io::Error::other("the watch ended")),
            }
        }
    }

    /// Blocks on the directory's changes until the watch is dropped (seen at the next change) or the directory goes.
    fn follow(directory: Directory, name: &OsString, tell: &mpsc::Sender<io::Result<()>>) {
        let ours: Vec<u16> = name.encode_wide().collect();
        // DWORD-aligned, as ReadDirectoryChangesW wants.
        let mut buffer = vec![0u32; 16 * 1024];
        loop {
            let mut got = 0u32;
            // SAFETY: the directory's handle and a buffer of the size given, both alive for the call.
            let read = unsafe {
                ReadDirectoryChangesW(
                    directory.0,
                    buffer.as_mut_ptr().cast(),
                    (buffer.len() * 4) as u32,
                    false,
                    FILE_NOTIFY_CHANGE_FILE_NAME
                        | FILE_NOTIFY_CHANGE_LAST_WRITE
                        | FILE_NOTIFY_CHANGE_SIZE,
                    Some(&mut got),
                    None,
                    None,
                )
            };
            if let Err(e) = read {
                let _ = tell.blocking_send(Err(io::Error::from_raw_os_error(e.code().0 & 0xffff)));
                break;
            }
            // Nothing returned: more changed than the buffer held, so the file may have.
            let changed = got == 0 || names_it(&buffer, got as usize, &ours);
            if changed
                && matches!(
                    tell.try_send(Ok(())),
                    Err(mpsc::error::TrySendError::Closed(_))
                )
            {
                break;
            }
            if tell.is_closed() {
                break;
            }
        }
        // SAFETY: the handle this thread was given, closed once.
        unsafe {
            let _ = CloseHandle(directory.0);
        }
    }

    /// Whether any FILE_NOTIFY_INFORMATION record in the first `got` bytes names `ours` (case-insensitively, as NTFS).
    fn names_it(buffer: &[u32], got: usize, ours: &[u16]) -> bool {
        let bytes: &[u8] =
            // SAFETY: the u32 buffer seen as its bytes.
            unsafe { std::slice::from_raw_parts(buffer.as_ptr().cast(), buffer.len() * 4) };
        let fold = |units: &[u16]| String::from_utf16_lossy(units).to_lowercase();
        let ours = fold(ours);
        let mut at = 0usize;
        let header = std::mem::offset_of!(FILE_NOTIFY_INFORMATION, FileName);
        while at + header <= got.min(bytes.len()) {
            // SAFETY: a record's header lies at `at`, read unaligned.
            let record: FILE_NOTIFY_INFORMATION =
                unsafe { std::ptr::read_unaligned(bytes[at..].as_ptr().cast()) };
            let start = at + header;
            let end = (start + record.FileNameLength as usize).min(bytes.len());
            let units: Vec<u16> = bytes[start..end]
                .as_chunks::<2>()
                .0
                .iter()
                .map(|pair| u16::from_le_bytes(*pair))
                .collect();
            if fold(&units) == ours {
                return true;
            }
            if record.NextEntryOffset == 0 {
                break;
            }
            at += record.NextEntryOffset as usize;
        }
        false
    }
}

#[cfg(not(any(target_os = "linux", windows)))]
mod imp {
    use std::ffi::OsStr;
    use std::io;
    use std::path::Path;

    pub struct Watch;

    impl Watch {
        pub fn new(_dir: &Path, _name: &OsStr) -> io::Result<Watch> {
            Err(io::Error::new(
                io::ErrorKind::Unsupported,
                "no file watcher on this platform",
            ))
        }

        pub async fn changed(&mut self) -> io::Result<()> {
            std::future::pending().await
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn scratch(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("remoted-watch-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    // A deadline for an event that should come at once, never a wait for one to happen.
    async fn within(changes: &mut FileChanges) -> io::Result<()> {
        tokio::time::timeout(Duration::from_secs(5), changes.changed())
            .await
            .expect("no change was told within 5 s")
    }

    #[tokio::test]
    async fn a_file_renamed_into_place_or_written_is_told_and_its_neighbours_are_not() {
        let dir = scratch("rename");
        let path = dir.join("remoted.json");
        std::fs::write(&path, "{}").unwrap();
        let mut changes = FileChanges::new(&path).unwrap();
        // A neighbour written, then the file replaced by rename as the agent does: the rename is what is told.
        std::fs::write(dir.join("machine.log"), "a line").unwrap();
        std::fs::write(dir.join("remoted.json.tmp"), r#"{"paused":true}"#).unwrap();
        std::fs::rename(dir.join("remoted.json.tmp"), &path).unwrap();
        within(&mut changes).await.unwrap();
        // Written in place.
        std::fs::write(&path, r#"{"paused":false}"#).unwrap();
        within(&mut changes).await.unwrap();
        std::fs::remove_dir_all(&dir).ok();
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn the_watch_ends_with_its_directory() {
        let dir = scratch("gone");
        let path = dir.join("remoted.json");
        std::fs::write(&path, "{}").unwrap();
        let mut changes = FileChanges::new(&path).unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
        // The file's removal is told first, then the watch's end.
        within(&mut changes).await.unwrap();
        assert!(within(&mut changes).await.is_err());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn records_naming_other_files_are_not_a_change_and_an_overflow_is() {
        fn record(mask: u32, name: &str) -> Vec<u8> {
            let mut padded = name.as_bytes().to_vec();
            padded.resize(name.len().div_ceil(16) * 16, 0);
            let event = libc::inotify_event {
                wd: 1,
                mask,
                cookie: 0,
                len: padded.len() as u32,
            };
            // SAFETY: the header's bytes, as the kernel writes them.
            let mut bytes = unsafe {
                std::slice::from_raw_parts(
                    std::ptr::from_ref(&event).cast::<u8>(),
                    std::mem::size_of::<libc::inotify_event>(),
                )
            }
            .to_vec();
            bytes.extend(padded);
            bytes
        }
        let name = std::ffi::OsStr::new("remoted.json");
        let neighbour = record(libc::IN_CLOSE_WRITE, "remoted.json.tmp");
        assert_eq!(imp::events(&neighbour, name), imp::Seen::default());
        let both = [neighbour, record(libc::IN_MOVED_TO, "remoted.json")].concat();
        assert!(imp::events(&both, name).changed);
        let overflow = record(libc::IN_Q_OVERFLOW, "");
        assert!(imp::events(&overflow, name).changed);
        let gone = record(libc::IN_IGNORED, "");
        assert_eq!(
            imp::events(&gone, name),
            imp::Seen {
                changed: false,
                ended: true
            }
        );
    }
}
