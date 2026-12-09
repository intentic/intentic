use std::collections::HashSet;
use std::io::{self, Read, Write};

use super::tarstream::{self, Reader};

/* A LAYER'S DELETIONS, TAKEN OUT OF ITS TAR BEFORE THE TAR GOES ANYWHERE.

An image layer says that a file went away with an empty marker beside where it was (the OCI whiteout): `.wh.<name>`
deletes `<name>`, and `.wh..wh..opq` in a directory says the directory's earlier contents are gone, keeping only what
this layer puts there. Docker reads those markers as it unpacks; `tar -x` inside a running container would create them
as files. So they are read here, on the host, into a list of deletions the container carries out first, and the tar
that goes on to `tar -x` is the rest of the layer, untouched.

Nothing is placed on, or removed from, a path the container has something mounted over: its volumes (`/work`,
`/history`), the files Docker binds in (`/etc/hosts`, `/etc/resolv.conf`), `/proc`, `/sys`, `/dev` and whatever else its
mount table names. What the image holds there is hidden by the mount in any container made from it, so leaving it alone
is what a recreate would show too. */

/// Paths, relative to `/`, that the container has something mounted on, or that are never written whatever its mount
/// table says.
#[derive(Debug, Clone, Default)]
pub struct Protected(Vec<String>);

/// What a live apply never writes even when the container's mount table does not name it.
pub const ALWAYS: [&str; 5] = ["proc", "sys", "dev", "work", "history"];

/// A layer path as a plain relative one: no leading `./` or `/`, no trailing `/`; the root reads as "".
pub fn normalize(path: &str) -> String {
    let mut rest = path;
    loop {
        if let Some(stripped) = rest.strip_prefix("./") {
            rest = stripped;
        } else if let Some(stripped) = rest.strip_prefix('/') {
            rest = stripped;
        } else {
            break;
        }
    }
    let rest = rest.trim_end_matches('/');
    if rest == "." {
        String::new()
    } else {
        rest.to_string()
    }
}

impl Protected {
    /// The paths given (absolute or relative), with [`ALWAYS`]; the root itself is never one.
    pub fn new<'a>(mounts: impl IntoIterator<Item = &'a str>) -> Self {
        let mut paths: Vec<String> = ALWAYS
            .iter()
            .copied()
            .chain(mounts)
            .map(normalize)
            .filter(|path| !path.is_empty())
            .collect();
        paths.sort();
        paths.dedup();
        Protected(paths)
    }

    /// Whether `path` is a protected path or lies under one.
    pub fn covers(&self, path: &str) -> bool {
        self.0.iter().any(|protected| {
            path == protected
                || path
                    .strip_prefix(protected.as_str())
                    .is_some_and(|rest| rest.starts_with('/'))
        })
    }

    /// The protected paths strictly under `dir` ("" is the root, under which every one is).
    pub fn under(&self, dir: &str) -> Vec<String> {
        self.0
            .iter()
            .filter(|protected| {
                dir.is_empty()
                    || protected
                        .strip_prefix(dir)
                        .is_some_and(|rest| rest.starts_with('/'))
            })
            .cloned()
            .collect()
    }

    pub fn paths(&self) -> &[String] {
        &self.0
    }
}

/// The mount points in a `/proc/self/mountinfo`, the container's own root left out. Its fifth field, with the kernel's
/// octal escapes (`\040` for a space) read back. Pure.
pub fn mount_points(mountinfo: &str) -> Vec<String> {
    mountinfo
        .lines()
        .filter_map(|line| line.split(' ').nth(4))
        .map(unescape_octal)
        .filter(|point| point != "/")
        .collect()
}

fn unescape_octal(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        if bytes[at] == b'\\'
            && at + 3 < bytes.len()
            && bytes[at + 1..at + 4]
                .iter()
                .all(|b| (b'0'..=b'7').contains(b))
        {
            let value =
                (bytes[at + 1] - b'0') * 64 + (bytes[at + 2] - b'0') * 8 + (bytes[at + 3] - b'0');
            out.push(value);
            at += 4;
        } else {
            out.push(bytes[at]);
            at += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// One deletion a layer asks for, relative to `/`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Delete {
    /// `.wh.<name>`: the path is gone, whatever it was.
    Remove(String),
    /// `.wh..wh..opq`: the directory's earlier contents are gone; the directory stays.
    Clear(String),
}

/// What a layer came to once its deletions were taken out.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Translated {
    pub deletes: Vec<Delete>,
    /// Entries passed on to `tar -x`.
    pub placed: u64,
    /// Entries and deletions left out because a mount covers them, the first few by path, for the report.
    pub skipped: u64,
    pub skipped_examples: Vec<String>,
}

const EXAMPLES: usize = 5;

impl Translated {
    fn skip(&mut self, path: &str) {
        self.skipped += 1;
        if self.skipped_examples.len() < EXAMPLES {
            self.skipped_examples.push(format!("/{path}"));
        }
    }
}

fn refused(what: String) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, what)
}

/// Reads one layer's tar from `layer` and writes the tar `tar -x` should unpack to `out`: every entry but the whiteout
/// markers, the root's own entry and what `protected` covers, byte for byte. The deletions come back in the order the
/// layer listed them; all of a layer's deletions are carried out before any of its files is placed (an OCI whiteout
/// only ever hides what lower layers put there).
///
/// Refused rather than approximated: a layer that clears the whole root, and one that would put a file (not a
/// directory) where a mount sits below it, both of which no running container can take without losing a mount.
pub fn translate(
    layer: impl Read,
    mut out: impl Write,
    protected: &Protected,
) -> io::Result<Translated> {
    let mut reader = Reader::new(layer);
    let mut translated = Translated::default();
    let mut dropped: HashSet<String> = HashSet::new();
    while let Some(entry) = reader.next()? {
        // A global PAX header describes the entries after it, whichever of them stay.
        if entry.kind == b'g' {
            reader.pass(&entry, &mut out)?;
            continue;
        }
        let path = normalize(&entry.path);
        let (parent, name) = match path.rfind('/') {
            Some(slash) => (&path[..slash], &path[slash + 1..]),
            None => ("", path.as_str()),
        };
        if name == ".wh..wh..opq" {
            reader.skip_data(&entry)?;
            if parent.is_empty() {
                return Err(refused("a layer that clears the whole filesystem (an opaque root) cannot be applied to a running sandbox".to_string()));
            }
            if protected.covers(parent) {
                translated.skip(parent);
            } else {
                translated.deletes.push(Delete::Clear(parent.to_string()));
            }
            continue;
        }
        if name.starts_with(".wh..wh.") {
            // aufs bookkeeping (`.wh..wh.plnk`, `.wh..wh.aufs`), never a file of the image.
            reader.skip_data(&entry)?;
            continue;
        }
        if let Some(gone) = name.strip_prefix(".wh.") {
            reader.skip_data(&entry)?;
            let target = if parent.is_empty() {
                gone.to_string()
            } else {
                format!("{parent}/{gone}")
            };
            if protected.covers(&target) {
                translated.skip(&target);
            } else {
                translated.deletes.push(Delete::Remove(target));
            }
            continue;
        }
        if path.is_empty() {
            // The root's own entry: its mode and times are the container's, not a layer's to change.
            reader.skip_data(&entry)?;
            continue;
        }
        if protected.covers(&path) {
            reader.skip_data(&entry)?;
            translated.skip(&path);
            dropped.insert(path);
            continue;
        }
        if !entry.is_dir() && !protected.under(&path).is_empty() {
            return Err(refused(format!(
                "a layer puts a file at /{path}, where something is mounted below it ({}): only a recreate can take that",
                protected.under(&path).iter().map(|p| format!("/{p}")).collect::<Vec<_>>().join(", ")
            )));
        }
        if entry.kind == b'1' {
            let target = normalize(&entry.link);
            if dropped.contains(&target) || protected.covers(&target) {
                reader.skip_data(&entry)?;
                translated.skip(&path);
                continue;
            }
        }
        reader.pass(&entry, &mut out)?;
        translated.placed += 1;
    }
    tarstream::finish(&mut out)?;
    out.flush()?;
    Ok(translated)
}

#[cfg(test)]
mod tests {
    use super::super::tarstream::build::Archive;
    use super::super::tarstream::Reader;
    use super::*;

    fn names(tar: &[u8]) -> Vec<String> {
        let mut reader = Reader::new(tar);
        let mut out = Vec::new();
        while let Some(entry) = reader.next().unwrap() {
            reader.skip_data(&entry).unwrap();
            out.push(entry.path);
        }
        out
    }

    fn run(tar: Vec<u8>, protected: &Protected) -> (Translated, Vec<String>) {
        let mut out = Vec::new();
        let translated = translate(tar.as_slice(), &mut out, protected).unwrap();
        (translated, names(&out))
    }

    #[test]
    fn a_whiteout_becomes_a_removal_and_leaves_the_tar() {
        let (translated, kept) = run(
            Archive::default()
                .dir("etc/")
                .file("etc/.wh.gone.conf", b"")
                .file("etc/new.conf", b"x")
                .file(".wh.toplevel", b"")
                .done(),
            &Protected::new([]),
        );
        assert_eq!(
            translated.deletes,
            vec![
                Delete::Remove("etc/gone.conf".to_string()),
                Delete::Remove("toplevel".to_string())
            ]
        );
        assert_eq!(kept, vec!["etc/", "etc/new.conf"]);
        assert_eq!(translated.placed, 2);
    }

    #[test]
    fn an_opaque_directory_is_cleared_and_keeps_what_the_layer_puts_in_it() {
        let (translated, kept) = run(
            Archive::default()
                .dir("opt/tool/")
                .file("opt/tool/.wh..wh..opq", b"")
                .file("opt/tool/fresh", b"new")
                .done(),
            &Protected::new([]),
        );
        assert_eq!(
            translated.deletes,
            vec![Delete::Clear("opt/tool".to_string())]
        );
        assert_eq!(kept, vec!["opt/tool/", "opt/tool/fresh"]);
    }

    #[test]
    fn nested_whiteouts_name_their_full_path_in_layer_order() {
        let (translated, kept) = run(
            Archive::default()
                .dir("./usr/")
                .dir("./usr/lib/")
                .dir("./usr/lib/a/")
                .file("./usr/lib/a/.wh..wh..opq", b"")
                .dir("./usr/lib/a/b/")
                .file("./usr/lib/a/b/.wh.c", b"")
                .file("./usr/lib/a/b/d", b"d")
                .done(),
            &Protected::new([]),
        );
        assert_eq!(
            translated.deletes,
            vec![
                Delete::Clear("usr/lib/a".to_string()),
                Delete::Remove("usr/lib/a/b/c".to_string())
            ]
        );
        assert_eq!(
            kept,
            vec![
                "./usr/",
                "./usr/lib/",
                "./usr/lib/a/",
                "./usr/lib/a/b/",
                "./usr/lib/a/b/d"
            ]
        );
    }

    #[test]
    fn mounted_paths_are_neither_written_nor_deleted() {
        let protected = Protected::new(["/etc/hosts", "/run/secrets/intentic-at-rest-key"]);
        let (translated, kept) = run(
            Archive::default()
                .dir("work/")
                .file("work/seed.txt", b"x")
                .file("history/.wh.old", b"")
                .file("etc/hosts", b"127.0.0.1 x")
                .file("etc/hostsfile-not-mounted", b"y")
                .file("proc/.wh..wh..opq", b"")
                .hardlink("etc/hosts-copy", "etc/hosts")
                .dir("run/")
                .dir("run/secrets/")
                .done(),
            &protected,
        );
        assert!(translated.deletes.is_empty());
        assert_eq!(
            kept,
            vec!["etc/hostsfile-not-mounted", "run/", "run/secrets/"]
        );
        assert_eq!(translated.skipped, 6);
        assert_eq!(translated.skipped_examples[0], "/work");
    }

    #[test]
    fn a_file_over_a_mounted_subtree_is_refused() {
        let protected = Protected::new(["/run/secrets/key"]);
        let tar = Archive::default().file("run", b"not a dir").done();
        let mut out = Vec::new();
        let error = translate(tar.as_slice(), &mut out, &protected).unwrap_err();
        assert!(error.to_string().contains("/run/secrets/key"), "{error}");
    }

    #[test]
    fn an_opaque_root_is_refused() {
        let tar = Archive::default().file(".wh..wh..opq", b"").done();
        assert!(translate(tar.as_slice(), Vec::new(), &Protected::new([])).is_err());
    }

    #[test]
    fn protection_matches_whole_path_segments() {
        let protected = Protected::new(["/etc/hosts"]);
        assert!(protected.covers("etc/hosts"));
        assert!(protected.covers("work/a/b"));
        assert!(!protected.covers("etc/hostsfile"));
        assert!(!protected.covers("etc"));
        assert_eq!(protected.under("etc"), vec!["etc/hosts".to_string()]);
        assert!(protected.under("et").is_empty());
    }

    #[test]
    fn mountinfo_names_every_mount_but_the_root() {
        let mountinfo = "\
1 0 0:1 / / rw - overlay overlay rw
2 1 0:2 / /proc rw - proc proc rw
3 1 8:1 /docker/volumes/w/_data /work rw - ext4 /dev/sda1 rw
4 1 8:1 /containers/x/hosts /etc/hosts rw - ext4 /dev/sda1 rw
5 1 8:1 /x /mnt/with\\040space rw - ext4 /dev/sda1 rw";
        assert_eq!(
            mount_points(mountinfo),
            vec!["/proc", "/work", "/etc/hosts", "/mnt/with space"]
        );
    }
}
