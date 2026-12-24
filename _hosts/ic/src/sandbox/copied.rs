//! A sandbox's own file, copied out to be read here.
//!
//! A sandbox is root in its container and writes these files itself, and `docker cp` brings a link out as the link it
//! is. Followed here it names a file of this computer's, so none is: what was copied is read only when it is a plain
//! file, and only as far as a file of its kind could go.

use std::io::Read;
use std::path::Path;

use crate::docker;
use crate::sandbox::inside;
use crate::util::{Fail, Result};

/// The longest file read: an environment recipe is the longest kind there is, and docker takes none near this.
const LARGEST: u64 = 16 * 1024 * 1024;

/// The bytes of a file `docker cp` put at `path`.
pub fn bytes(path: &Path) -> Result<Vec<u8>> {
    let no_file = |why: &str| Fail(format!("it is not a file ic reads ({why})"));
    let file = open(path).map_err(|err| no_file(&err.to_string()))?;
    let meta = file.metadata().map_err(|err| no_file(&err.to_string()))?;
    if !meta.is_file() {
        return Err(no_file("not a plain file"));
    }
    let mut read = Vec::new();
    file.take(LARGEST + 1)
        .read_to_end(&mut read)
        .map_err(|err| no_file(&err.to_string()))?;
    if read.len() as u64 > LARGEST {
        return Err(no_file("too long"));
    }
    Ok(read)
}

/// Neither follows a link nor waits for somebody to write into a pipe.
#[cfg(unix)]
fn open(path: &Path) -> std::io::Result<std::fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
}

#[cfg(not(unix))]
fn open(path: &Path) -> std::io::Result<std::fs::File> {
    if !std::fs::symlink_metadata(path)?.is_file() {
        return Err(std::io::Error::other("not a plain file"));
    }
    std::fs::File::open(path)
}

/// What was copied, as text. Bytes that are none are refused rather than read with something else in their place: a
/// recipe is built from what is read here.
pub fn as_text(copied: Vec<u8>) -> Result<String> {
    String::from_utf8(copied).map_err(|_| Fail("it is not text".to_string()))
}

/// The text of `path` in `container`, running or not; None when it holds no such file. Fails when it could not be told,
/// or what is there is no file, or no text.
pub fn text(container: &str, path: &str) -> Result<Option<String>> {
    file(container, path)?.map(as_text).transpose()
}

/// The bytes of `path` in `container`, as [`text`] reads them.
pub fn file(container: &str, path: &str) -> Result<Option<Vec<u8>>> {
    let dir =
        tempfile::tempdir().map_err(|_| Fail("no temporary folder to copy into".to_string()))?;
    let dest = dir.path().join("copied");
    match docker::cp_out(container, path, &dest) {
        None => bytes(&dest).map(Some),
        Some(why) if inside::absent(&why) => Ok(None),
        Some(why) => Err(Fail(why)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::world::{Reply, World};

    #[test]
    fn a_file_of_the_sandboxs_is_read_and_one_it_has_not_is_told_apart_from_no_answer() {
        let world = World::new();
        world.docker.copies("cp box:/note", "FROM x\n\n");
        world.docker.refused(
            "cp box:/none",
            "Error response from daemon: Could not find the file /none in container box",
        );
        world.docker.refused(
            "cp box:/down",
            "error during connect: is the docker daemon running",
        );
        assert_eq!(text("box", "/note").unwrap().as_deref(), Some("FROM x\n\n"));
        assert_eq!(text("box", "/none").unwrap(), None);
        assert!(text("box", "/down")
            .unwrap_err()
            .0
            .starts_with("error during connect"));
    }

    #[cfg(unix)]
    #[test]
    fn a_link_out_of_the_sandbox_is_not_followed_into_this_computers_files() {
        let world = World::new();
        let own = world.home().join("own");
        std::fs::write(&own, "this computer's").unwrap();
        world.docker.on(
            "cp box:/note",
            Reply::Linked(own.to_string_lossy().into_owned()),
        );
        let why = text("box", "/note").unwrap_err().0;
        assert!(why.starts_with("it is not a file ic reads"), "{why}");
    }

    #[test]
    fn neither_a_folder_nor_bytes_that_are_no_text_nor_an_endless_file_is_read() {
        let world = World::new();
        world.docker.on(
            "cp box:/folder",
            Reply::Runs("for to; do :; done; mkdir \"$to\"".into()),
        );
        world
            .docker
            .on("cp box:/bytes", Reply::Copied(vec![0xff, 0xfe]));
        world.docker.on(
            "cp box:/long",
            Reply::Runs("for to; do :; done; truncate -s 17M \"$to\"".into()),
        );
        assert!(text("box", "/folder")
            .unwrap_err()
            .0
            .starts_with("it is not a file ic reads"));
        assert_eq!(text("box", "/bytes").unwrap_err().0, "it is not text");
        assert_eq!(file("box", "/bytes").unwrap(), Some(vec![0xff, 0xfe]));
        assert!(text("box", "/long").unwrap_err().0.contains("too long"));
    }
}
