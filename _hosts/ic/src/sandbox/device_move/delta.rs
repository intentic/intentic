use std::io::{BufRead, Write};

use sha2::{Digest, Sha256};

use crate::util::{bail, Fail, Result};

/* WHAT CHANGED IN A VOLUME SINCE THE LAST LOOK (2026-12-09, the warm move: mod.rs "THE WARM MOVE"). A volume's index is
one `find` over it, sorted by path: per entry its type, size, mtime, ctime, inode, link count, mode, owner and path, and
first the moment the look began on the engine's own clock. Two indexes of one volume on one engine say what to send:
an entry is unchanged only when all of those are equal AND its ctime is older than the earlier look by more than the
clock's grain. The ctime is what makes this sound where rsync's size-and-mtime check is not: nothing in a sandbox can
set it (npm writes every file of a package with one fixed mtime, so a version bump of the same size would pass a size
and mtime check), and a write after the look always moves it. An entry whose ctime sits within RACY_SECS of the look
may have been written again within the same clock tick after `find` read it, so it is sent whatever it says (git's
"racily clean" rule).

The tar that follows a look reads exactly the paths the look listed (`--no-recursion -T -`), never the tree as it is by
then: so whatever the target holds is always inside the last look's paths, and the removals the next look finds (what
the last one had and this one has not) leave the target holding only what the newest look listed. A file made and
deleted between two looks never reaches the target; one deleted between the look and its tar is skipped by tar, and the
next look either lists it no more (removed, a no-op) or lists it made again (new inode, sent). The look made under stop
is the authoritative one: its tar is strict, and its manifest is what the target checks its copy against. */

/// How close to the look an entry's ctime may be before it is sent whatever it says: a filesystem with one-second
/// timestamps, and a kernel whose ctime is a coarse tick, are both inside it.
pub const RACY_SECS: f64 = 2.0;

/// The look itself, run in a helper with the volume at /v: the engine's clock as the first record, then every entry but
/// sockets (tar carries none), NUL-terminated and sorted by path (field 10 to the end, so a path's spaces are its own).
/// The list is written to the helper's own /tmp before sorting so `find`'s exit status is kept: a look under stop that
/// could not read every entry must fail, not list fewer.
pub const SCRIPT: &str = "cd /v && printf 'S %s\\0' \"$(date +%s.%N)\" && \
find . -xdev ! -type s -printf '%y %s %T@ %C@ %i %n %m %U %G %p\\0' > /tmp/i; s=$?; \
LC_ALL=C sort -z -t ' ' -k10 /tmp/i || exit 70; exit $s";

/// The exit status of the look's sort, as distinct from `find`'s own: no index came out at all.
pub const SORT_FAILED: i32 = 70;

/// One entry of an index.
#[derive(Clone, Debug, PartialEq)]
pub struct Entry {
    /// Everything but the path, as `find` printed it: what "unchanged" compares.
    pub attrs: Vec<u8>,
    /// `find`'s type letter (f, d, l, p, c, b).
    pub kind: u8,
    pub size: u64,
    /// Seconds since the epoch, for the racy rule only (equality reads `attrs`).
    pub ctime: f64,
    /// `./a/b`, or `.` for the volume's top.
    pub path: Vec<u8>,
}

/// Read one record: nine fields, then the path (which may hold spaces). None for anything else. Pure.
pub fn parse_entry(record: &[u8]) -> Option<Entry> {
    let mut at = 0;
    let mut cuts = [0usize; 9];
    for cut in cuts.iter_mut() {
        let space = record[at..].iter().position(|b| *b == b' ')?;
        at += space;
        *cut = at;
        at += 1;
    }
    let field = |n: usize| -> &[u8] {
        let from = if n == 0 { 0 } else { cuts[n - 1] + 1 };
        &record[from..cuts[n]]
    };
    let kind = match field(0) {
        [kind] => *kind,
        _ => return None,
    };
    let size = std::str::from_utf8(field(1)).ok()?.parse().ok()?;
    let ctime = std::str::from_utf8(field(3)).ok()?.parse().ok()?;
    let path = record[at..].to_vec();
    if path.is_empty() || !(path == b"." || path.starts_with(b"./")) {
        return None;
    }
    Some(Entry {
        attrs: record[..cuts[8]].to_vec(),
        kind,
        size,
        ctime,
        path,
    })
}

/// An index read in order: its look's moment, then its entries, each path after the one before (refused otherwise, so
/// a merge of two never mistakes disorder for a removal).
pub struct Reader<R: BufRead> {
    from: R,
    /// When the look began, on the engine's clock; None when it did not say (every entry is then racy).
    pub snapshot: Option<f64>,
    last: Option<Vec<u8>>,
    record: Vec<u8>,
}

impl<R: BufRead> Reader<R> {
    pub fn new(mut from: R) -> Result<Reader<R>> {
        let mut head = Vec::new();
        from.read_until(0, &mut head)?;
        if head.last() == Some(&0) {
            head.pop();
        }
        let Some(moment) = head.strip_prefix(b"S ") else {
            bail!("a volume's file list did not begin with its moment.");
        };
        // `date` without nanoseconds (a busybox) prints `%N` itself: the whole seconds still stand.
        let text = String::from_utf8_lossy(moment);
        let snapshot = text
            .parse::<f64>()
            .ok()
            .or_else(|| text.split('.').next()?.parse::<f64>().ok());
        Ok(Reader {
            from,
            snapshot,
            last: None,
            record: Vec::new(),
        })
    }

    pub fn next_entry(&mut self) -> Result<Option<Entry>> {
        self.record.clear();
        let read = self.from.read_until(0, &mut self.record)?;
        if read == 0 {
            return Ok(None);
        }
        if self.record.last() == Some(&0) {
            self.record.pop();
        }
        let Some(entry) = parse_entry(&self.record) else {
            bail!(
                "a volume's file list holds a line that is not an entry ({}).",
                String::from_utf8_lossy(&self.record[..self.record.len().min(120)])
            );
        };
        if self
            .last
            .as_deref()
            .is_some_and(|last| last >= entry.path.as_slice())
        {
            bail!("a volume's file list is out of order.");
        }
        self.last = Some(entry.path.clone());
        Ok(Some(entry))
    }

    /// Whether an entry of THIS (the earlier) look may have changed again within its clock's tick. Pure.
    pub fn racy(&self, entry: &Entry) -> bool {
        self.snapshot
            .is_none_or(|snapshot| entry.ctime >= snapshot - RACY_SECS)
    }
}

/// What one look sends against the last: how many entries, how many bytes of file content, how many removals.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Changes {
    pub send: u64,
    pub bytes: u64,
    pub remove: u64,
}

fn put(to: &mut impl Write, path: &[u8]) -> Result<()> {
    to.write_all(path)?;
    to.write_all(&[0])?;
    Ok(())
}

fn content(entry: &Entry) -> u64 {
    if entry.kind == b'f' {
        entry.size
    } else {
        0
    }
}

/// Merge two looks of one volume (both sorted by path): the paths to send go to `send`, those to remove to `remove`,
/// NUL-terminated and in path order. With no earlier look, everything is sent. An entry that changed type is removed
/// first and then sent, since tar cannot write a file where a folder stands. Pure over its readers and writers.
pub fn diff<A: BufRead, B: BufRead>(
    old: Option<&mut Reader<A>>,
    new: &mut Reader<B>,
    send: &mut impl Write,
    remove: &mut impl Write,
) -> Result<Changes> {
    let mut changes = Changes::default();
    let Some(old) = old else {
        while let Some(entry) = new.next_entry()? {
            put(send, &entry.path)?;
            changes.send += 1;
            changes.bytes += content(&entry);
        }
        return Ok(changes);
    };
    let mut was = old.next_entry()?;
    let mut now = new.next_entry()?;
    loop {
        match (was.take(), now.take()) {
            (None, None) => return Ok(changes),
            (Some(gone), None) => {
                put(remove, &gone.path)?;
                changes.remove += 1;
                was = old.next_entry()?;
            }
            (None, Some(made)) => {
                put(send, &made.path)?;
                changes.send += 1;
                changes.bytes += content(&made);
                now = new.next_entry()?;
            }
            (Some(before), Some(after)) => match before.path.cmp(&after.path) {
                std::cmp::Ordering::Less => {
                    put(remove, &before.path)?;
                    changes.remove += 1;
                    was = old.next_entry()?;
                    now = Some(after);
                }
                std::cmp::Ordering::Greater => {
                    put(send, &after.path)?;
                    changes.send += 1;
                    changes.bytes += content(&after);
                    was = Some(before);
                    now = new.next_entry()?;
                }
                std::cmp::Ordering::Equal => {
                    if before.kind != after.kind {
                        put(remove, &before.path)?;
                        changes.remove += 1;
                    }
                    if before.attrs != after.attrs || old.racy(&before) {
                        put(send, &after.path)?;
                        changes.send += 1;
                        changes.bytes += content(&after);
                    }
                    was = old.next_entry()?;
                    now = new.next_entry()?;
                }
            },
        }
    }
}

/// What both ends of a warm move compare a volume by: how many entries that are not folders, and a hash over each
/// one's type, size and path in path order. The same facts the cold move's MANIFEST lists (engine/moves.rs), read off
/// the index both sides take anyway, so the look under stop is not followed by a second walk of the volume. Answers
/// (entries, hash, bytes of file content). Pure.
pub fn manifest<R: BufRead>(index: &mut Reader<R>) -> Result<(u64, String, u64)> {
    let mut hasher = Sha256::new();
    let mut count = 0u64;
    let mut bytes = 0u64;
    while let Some(entry) = index.next_entry()? {
        if entry.kind == b'd' {
            continue;
        }
        count += 1;
        bytes += content(&entry);
        hasher.update([entry.kind, b' ']);
        hasher.update(entry.size.to_string().as_bytes());
        hasher.update(b" ");
        hasher.update(&entry.path);
        hasher.update([0u8]);
    }
    let hex = hasher
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    Ok((count, hex, bytes))
}

/// The removals a target accepts: each `./`-relative, inside the volume, never its top. The source is authenticated,
/// and the helper that removes them sees only the volume, but a path that climbs out is refused all the same. Pure.
pub fn removals(list: &[u8]) -> Result<Vec<&[u8]>> {
    let mut paths = Vec::new();
    for path in list.split(|b| *b == 0).filter(|path| !path.is_empty()) {
        let inside = path.starts_with(b"./")
            && path.len() > 2
            && !path
                .split(|b| *b == b'/')
                .skip(1)
                .any(|part| part == b".." || part.is_empty());
        if !inside {
            return Err(Fail(format!(
                "the other computer asked to remove a path outside the volume ({}).",
                String::from_utf8_lossy(&path[..path.len().min(120)])
            )));
        }
        paths.push(path);
    }
    Ok(paths)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    /// An index as the look prints it: the moment, then `entries` (already in path order).
    fn index(snapshot: &str, entries: &[&str]) -> Vec<u8> {
        let mut out = format!("S {snapshot}\0").into_bytes();
        for entry in entries {
            out.extend_from_slice(entry.as_bytes());
            out.push(0);
        }
        out
    }

    fn reader(bytes: &[u8]) -> Reader<Cursor<Vec<u8>>> {
        Reader::new(Cursor::new(bytes.to_vec())).unwrap()
    }

    fn paths(list: &[u8]) -> Vec<String> {
        list.split(|b| *b == 0)
            .filter(|path| !path.is_empty())
            .map(|path| String::from_utf8_lossy(path).to_string())
            .collect()
    }

    fn run(old: Option<&[u8]>, new: &[u8]) -> (Vec<String>, Vec<String>, Changes) {
        let mut old = old.map(reader);
        let mut new = reader(new);
        let (mut send, mut remove) = (Vec::new(), Vec::new());
        let changes = diff(old.as_mut(), &mut new, &mut send, &mut remove).unwrap();
        (paths(&send), paths(&remove), changes)
    }

    // A look at 1000.5: entries written long before it, and one a moment before it (racy).
    const ROOT: &str = "d 4096 900.0 900.0 2 3 755 0 0 .";
    const A: &str = "f 10 900.0 900.0 11 1 644 0 0 ./a";
    const DIR: &str = "d 4096 900.0 900.0 12 2 755 0 0 ./dir";
    const B: &str = "f 20 900.0 900.0 13 1 644 0 0 ./dir/b file";

    #[test]
    fn an_entry_reads_its_fields_and_a_path_with_spaces() {
        let entry = parse_entry(B.as_bytes()).unwrap();
        assert_eq!(entry.kind, b'f');
        assert_eq!(entry.size, 20);
        assert_eq!(entry.ctime, 900.0);
        assert_eq!(entry.path, b"./dir/b file");
        assert_eq!(entry.attrs, b"f 20 900.0 900.0 13 1 644 0 0");
        assert!(parse_entry(b"f 1 2 3").is_none());
        assert!(parse_entry(b"f 1 2 3 4 5 6 7 8 /etc/passwd").is_none());
        assert!(parse_entry(b"ff 1 2 3 4 5 6 7 8 ./x").is_none());
    }

    #[test]
    fn with_no_earlier_look_everything_is_sent() {
        let (send, remove, changes) = run(None, &index("1000.5", &[ROOT, A, DIR, B]));
        assert_eq!(send, [".", "./a", "./dir", "./dir/b file"]);
        assert!(remove.is_empty());
        assert_eq!(
            changes,
            Changes {
                send: 4,
                bytes: 30,
                remove: 0
            }
        );
    }

    #[test]
    fn an_unchanged_volume_sends_nothing() {
        let both = index("1000.5", &[ROOT, A, DIR, B]);
        let (send, remove, changes) = run(Some(&both), &both);
        assert!(send.is_empty() && remove.is_empty(), "{send:?} {remove:?}");
        assert_eq!(changes, Changes::default());
    }

    #[test]
    fn added_changed_and_removed_files_are_each_told() {
        let old = index(
            "1000.5",
            &[ROOT, A, DIR, B, "f 5 900.0 900.0 14 1 644 0 0 ./gone"],
        );
        let new = index(
            "2000.0",
            &[
                // The top changed (an entry came and went in it).
                "d 4096 1500.0 1500.0 2 3 755 0 0 .",
                // Rewritten in place, same size: only the ctime and mtime moved.
                "f 10 1500.0 1500.0 11 1 644 0 0 ./a",
                DIR,
                B,
                "f 7 1500.0 1500.0 15 1 644 0 0 ./new",
            ],
        );
        let (send, remove, changes) = run(Some(&old), &new);
        assert_eq!(send, [".", "./a", "./new"]);
        assert_eq!(remove, ["./gone"]);
        assert_eq!(
            changes,
            Changes {
                send: 3,
                bytes: 17,
                remove: 1
            }
        );
    }

    #[test]
    fn a_change_only_the_ctime_shows_is_still_sent() {
        // npm's fixed mtime: same size, same mtime, only the ctime says it was written again.
        let old = index(
            "1000.5",
            &[ROOT, "f 10 499162500.0 900.0 11 1 644 0 0 ./pkg.json"],
        );
        let new = index(
            "2000.0",
            &[ROOT, "f 10 499162500.0 1500.0 11 1 644 0 0 ./pkg.json"],
        );
        assert_eq!(run(Some(&old), &new).0, ["./pkg.json"]);
        // An owner or mode change moves the ctime too, and is in the compared fields besides.
        let new = index(
            "2000.0",
            &[ROOT, "f 10 499162500.0 900.0 11 1 600 0 0 ./pkg.json"],
        );
        assert_eq!(run(Some(&old), &new).0, ["./pkg.json"]);
    }

    #[test]
    fn an_entry_written_just_before_the_earlier_look_is_sent_again() {
        let racy = "f 10 999.0 999.0 11 1 644 0 0 ./a";
        let old = index("1000.5", &[ROOT, racy]);
        let new = index("2000.0", &[ROOT, racy]);
        assert_eq!(run(Some(&old), &new).0, ["./a"]);
        // A look that could not say its moment trusts nothing.
        let old = index("garbage", &[ROOT, A]);
        let new = index("2000.0", &[ROOT, A]);
        assert_eq!(run(Some(&old), &new).0, [".", "./a"]);
        // `date` without nanoseconds still gives its whole seconds.
        assert_eq!(reader(&index("1000.%N", &[])).snapshot, Some(1000.0));
    }

    #[test]
    fn a_file_that_became_a_folder_is_removed_then_sent() {
        let old = index("1000.5", &[ROOT, "f 3 900.0 900.0 11 1 644 0 0 ./x"]);
        let new = index(
            "2000.0",
            &[
                ROOT,
                "d 4096 1500.0 1500.0 16 2 755 0 0 ./x",
                "f 1 1500.0 1500.0 17 1 644 0 0 ./x/y",
            ],
        );
        let (send, remove, _) = run(Some(&old), &new);
        assert_eq!(remove, ["./x"]);
        assert_eq!(send, ["./x", "./x/y"]);
    }

    #[test]
    fn a_removed_folder_lists_its_contents_too() {
        let old = index("1000.5", &[ROOT, DIR, B]);
        let new = index("2000.0", &[ROOT]);
        assert_eq!(run(Some(&old), &new).1, ["./dir", "./dir/b file"]);
    }

    #[test]
    fn an_index_out_of_order_is_refused() {
        let mut bad = reader(&index("1000.5", &[ROOT, DIR, A]));
        bad.next_entry().unwrap();
        bad.next_entry().unwrap();
        assert!(bad.next_entry().unwrap_err().0.contains("out of order"));
        assert!(Reader::new(Cursor::new(b"f 1 2 3 4 5 6 7 8 ./x\0".to_vec())).is_err());
    }

    #[test]
    fn the_manifest_counts_what_is_not_a_folder_and_ignores_times() {
        let one = manifest(&mut reader(&index("1.0", &[ROOT, A, DIR, B]))).unwrap();
        assert_eq!((one.0, one.2), (2, 30));
        // The same files with other times, inodes and owners: the same manifest (the target's copy has its own).
        let other = manifest(&mut reader(&index(
            "5.0",
            &[
                "d 4096 7.0 7.0 9 3 700 1 1 .",
                "f 10 7.0 7.0 99 1 600 1 1 ./a",
                "d 4096 7.0 7.0 98 2 700 1 1 ./dir",
                "f 20 7.0 7.0 97 1 600 1 1 ./dir/b file",
            ],
        )))
        .unwrap();
        assert_eq!(one, other);
        let fewer = manifest(&mut reader(&index("1.0", &[ROOT, A]))).unwrap();
        assert_ne!(one, fewer);
        let resized = manifest(&mut reader(&index(
            "1.0",
            &[ROOT, "f 11 900.0 900.0 11 1 644 0 0 ./a", DIR, B],
        )))
        .unwrap();
        assert_ne!(one.1, resized.1);
    }

    #[test]
    fn removals_stay_inside_the_volume() {
        assert_eq!(
            removals(b"./a\0./dir/b file\0").unwrap(),
            [b"./a".as_slice(), b"./dir/b file".as_slice()]
        );
        for bad in [
            &b"/etc\0"[..],
            b"./../x\0",
            b"./a/../../x\0",
            b".\0",
            b"./\0",
            b"a\0",
            b"./a//b\0",
        ] {
            assert!(removals(bad).is_err(), "{}", String::from_utf8_lossy(bad));
        }
        assert!(removals(b"").unwrap().is_empty());
    }

    /// The look's script over a real folder, as the helper runs it (GNU find and sort), read and diffed: the index
    /// format is find's, so this pins the two together.
    #[cfg(unix)]
    #[test]
    fn the_script_lists_a_real_folder_in_the_order_the_reader_wants() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join("a b/c")).unwrap();
        std::fs::write(root.join("a b/c/f one"), b"hello").unwrap();
        std::fs::write(root.join("a-"), b"x").unwrap();
        std::fs::write(root.join("z"), b"").unwrap();
        let scratch = tempfile::tempdir().unwrap();
        let script = SCRIPT
            .replacen("cd /v", &format!("cd '{}'", root.display()), 1)
            .replace("/tmp/i", &scratch.path().join("i").display().to_string());
        let ran = std::process::Command::new("sh")
            .args(["-c", &script])
            .output()
            .unwrap();
        if !ran.status.success() {
            // No GNU find here (a BSD userland): the helper image always has one.
            eprintln!("skipped: {}", String::from_utf8_lossy(&ran.stderr));
            return;
        }
        let mut first = reader(&ran.stdout);
        let mut listed = Vec::new();
        while let Some(entry) = first.next_entry().unwrap() {
            listed.push(String::from_utf8_lossy(&entry.path).to_string());
        }
        assert_eq!(
            listed,
            [".", "./a b", "./a b/c", "./a b/c/f one", "./a-", "./z"]
        );
        assert!(first.snapshot.is_some());
        let (send, remove, changes) = run(None, &ran.stdout);
        assert_eq!(send.len(), 6);
        assert!(remove.is_empty());
        assert_eq!(changes.bytes, 6);
    }
}
