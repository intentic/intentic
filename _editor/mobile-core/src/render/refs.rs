//! What a message's words name: where a link goes, and the file paths in its prose, by the grammar the web links by
//! (sandbox-contract `text/files/file-mentions.ts`, `lib/markdown/markdownFileLinks.ts`). The web looks a path up in the
//! workspace's tree as it draws it; here it goes as it was written, and the file's page finds what it means.

use super::{ACT_TARGET, Builder, SPAN_CODE, SPAN_LINK, SPAN_PRESS, press};
use crate::wire::transcript::NamedArtifact;

/// Where every sandbox keeps its workspace.
const ROOT: &str = "/work/";
/// The folder agents leave what they made in (`text/files/artifacts-dir.ts`).
pub const ARTIFACTS: &str = ".intentic/records/artifacts/";

/// Where a link to `dest` goes: a web address, or `file:<path>[:<line>]`. `None` for one that leads nowhere from here: a
/// place on the same page, a path outside the workspace.
pub fn goes(dest: &str, names: &[NamedArtifact]) -> Option<String> {
    let dest = without_local_scheme(dest);
    if dest.is_empty() || dest.starts_with('#') {
        return None;
    }
    if let Some(host) = dest.strip_prefix("//") {
        return Some(format!("https://{host}"));
    }
    if has_scheme(dest) {
        return Some(dest.to_owned());
    }
    file(&decoded(dest), names)
}

/// `written` as a target: its workspace path and its line.
fn file(written: &str, names: &[NamedArtifact]) -> Option<String> {
    let (path, line) = parse(written);
    let path = named(path, names).or_else(|| workspace_path(path))?;
    Some(match line {
        Some(line) => format!("file:{path}:{line}"),
        None => format!("file:{path}"),
    })
}

/// The artifact a message is known to name so (`TranscriptRow.artifacts`).
fn named(path: &str, names: &[NamedArtifact]) -> Option<String> {
    let key = if path.len() > 1 {
        path.trim_end_matches('/')
    } else {
        path
    };
    names
        .iter()
        .find(|one| one.name == key)
        .map(|one| one.path.clone())
}

/// What a path spells out in the artifacts folder, whichever copy of the workspace it was written from.
pub fn artifact_path(path: &str) -> Option<&str> {
    let at = path.find(ARTIFACTS)?;
    (at == 0 || path.starts_with('/') && path[..at].ends_with('/')).then(|| &path[at..])
}

/// A path as the workspace has it; `None` outside of it.
fn workspace_path(path: &str) -> Option<String> {
    if let Some(path) = artifact_path(path) {
        return Some(path.to_owned());
    }
    if path.starts_with('/') {
        return path
            .strip_prefix(ROOT)
            .filter(|path| !path.is_empty())
            .map(str::to_owned);
    }
    if path.starts_with('~') {
        return None;
    }
    if let Some(path) = path.strip_prefix("./") {
        return Some(path.to_owned()).filter(|path| !path.is_empty());
    }
    // A side of a git diff (`a/src/x.ts`).
    let mut chars = path.chars();
    let side = matches!(
        chars.next(),
        Some('a' | 'b' | 'i' | 'w' | 'c' | 'o' | '1' | '2')
    ) && chars.next() == Some('/')
        && path.len() > 2;
    Some(if side { &path[2..] } else { path }.to_owned())
}

/// The schemes agents put before a path of this container (`file:`, `sandbox:`), taken off.
fn without_local_scheme(dest: &str) -> &str {
    let after = |scheme: &str| {
        dest.get(..scheme.len())
            .filter(|start| start.eq_ignore_ascii_case(scheme))
            .map(|_| &dest[scheme.len()..])
    };
    let path = after("file://localhost")
        .filter(|path| path.starts_with('/'))
        .or_else(|| after("file://").filter(|path| path.starts_with('/')))
        .or_else(|| after("file:").filter(|path| path.starts_with('/') && !path.starts_with("//")))
        .or_else(|| after("sandbox:").filter(|path| path.starts_with('/')));
    path.unwrap_or(dest)
}

/// Whether `dest` starts with a scheme (`mailto:`). A bare file's name and its line (`notes.md:12`) does not.
fn has_scheme(dest: &str) -> bool {
    let Some((scheme, rest)) = dest.split_once(':') else {
        return false;
    };
    scheme.starts_with(|c: char| c.is_ascii_alphabetic())
        && scheme
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'+' | b'.' | b'-'))
        && !(scheme.contains('.')
            && rest.starts_with(|c: char| c.is_ascii_digit())
            && rest.bytes().all(|c| c.is_ascii_digit() || c == b':'))
}

/// `text` with its percent escapes read back; as it was written where one of them is none.
fn decoded(text: &str) -> String {
    if !text.contains('%') {
        return text.to_owned();
    }
    let bytes = text.as_bytes();
    let mut read = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        if bytes[at] != b'%' {
            read.push(bytes[at]);
            at += 1;
            continue;
        }
        let digit = |at: usize| (*bytes.get(at)? as char).to_digit(16);
        let (Some(high), Some(low)) = (digit(at + 1), digit(at + 2)) else {
            return text.to_owned();
        };
        read.push((high * 16 + low) as u8);
        at += 3;
    }
    String::from_utf8(read).unwrap_or_else(|_| text.to_owned())
}

fn is_number(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|c| c.is_ascii_digit())
}

/// A reference's path and its line: `a.ts:12:3`, `a.ts(12,3)`, `a.ts#L12-L20`.
fn parse(written: &str) -> (&str, Option<&str>) {
    if let Some((path, lines)) = written.rsplit_once("#L") {
        let (line, end) = lines.split_once('-').unwrap_or((lines, "0"));
        if is_number(line) && is_number(end.strip_prefix('L').unwrap_or(end)) {
            return (path, Some(line));
        }
    }
    let numbered = |text: &'_ str| {
        text.rsplit_once(':')
            .filter(|(_, n)| is_number(n))
            .is_some()
    };
    if numbered(written)
        && let Some((path, line)) = written.rsplit_once(':')
    {
        return match path.rsplit_once(':') {
            Some((path, line)) if is_number(line) => (path, Some(line)),
            _ => (path, Some(line)),
        };
    }
    if let Some((path, place)) = written.strip_suffix(')').and_then(|w| w.rsplit_once('('))
        && let Some((line, column)) = place.split_once(',')
        && is_number(line)
        && is_number(column)
    {
        return (path, Some(line));
    }
    (written, None)
}

/// A character of a path's part.
fn part(c: u8) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, b'_' | b'.' | b'@' | b'+' | b'-')
}

/// The next path in `text` from `from` on, as its bytes: a folder, a name with an extension, and a line it may end on
/// (`FILE_REF`). Never one inside an address or a longer word.
fn next(text: &str, from: usize) -> Option<(usize, usize)> {
    let bytes = text.as_bytes();
    let mut at = from;
    loop {
        // Every one has a folder in it.
        let slash = at + bytes[at..].iter().position(|c| *c == b'/')?;
        let mut start = slash;
        while start > at && part(bytes[start - 1]) {
            start -= 1;
        }
        let mut end = slash;
        while end < bytes.len() && (part(bytes[end]) || bytes[end] == b'/') {
            end += 1;
        }
        let apart = start == 0
            || !(part(bytes[start - 1]) || matches!(bytes[start - 1], b'/' | b':' | b'~'));
        if apart
            && !bytes[start..].starts_with(b"www.")
            && let Some(stop) = path_end(bytes, start, end)
        {
            return Some((
                start,
                stop + if stop == end {
                    line_after(&bytes[end..])
                } else {
                    0
                },
            ));
        }
        at = end;
    }
}

/// Where the path at the start of `start..end`, a run of parts and slashes, ends.
fn path_end(bytes: &[u8], start: usize, end: usize) -> Option<usize> {
    let mut parts = Vec::new();
    let mut at = start + usize::from(bytes[start] == b'/');
    while at < end && bytes[at] != b'/' {
        let to = bytes[at..end]
            .iter()
            .position(|c| *c == b'/')
            .map_or(end, |to| at + to);
        parts.push((at, to));
        at = to + 1;
    }
    parts.iter().skip(1).rev().find_map(|&(from, to)| {
        (from + 1..to)
            .rev()
            .filter(|&dot| bytes[dot] == b'.')
            .find_map(|dot| {
                let stop = (dot + 1..to)
                    .find(|&at| !bytes[at].is_ascii_alphanumeric())
                    .unwrap_or(to);
                bytes[dot + 1..stop]
                    .iter()
                    .any(u8::is_ascii_alphabetic)
                    .then_some(stop)
            })
    })
}

/// How long the line a path ends on is: `:12`, `:12:3` or `(12,3)`.
fn line_after(bytes: &[u8]) -> usize {
    let digits = |from: usize| {
        bytes[from.min(bytes.len())..]
            .iter()
            .take_while(|c| c.is_ascii_digit())
            .count()
    };
    let is = |at: usize, c: u8| bytes.get(at) == Some(&c);
    let first = digits(1);
    if first == 0 {
        return 0;
    }
    if is(0, b':') {
        let column = if is(first + 1, b':') {
            digits(first + 2)
        } else {
            0
        };
        return first + 1 + if column > 0 { column + 1 } else { 0 };
    }
    let column = digits(first + 2);
    let closed = is(0, b'(') && is(first + 1, b',') && column > 0 && is(first + 2 + column, b')');
    if closed { first + column + 3 } else { 0 }
}

impl Builder {
    /// Names the artifacts the words to come are known to name.
    pub fn name(&mut self, names: Vec<NamedArtifact>) {
        self.names = names;
    }

    /// `text`, each path in it a link to its file, said by the file's name alone.
    pub(super) fn referenced(&mut self, text: &str) {
        let mut done = 0;
        let mut at = 0;
        while let Some((from, to)) = next(text, at) {
            at = to;
            let Some(target) = file(&text[from..to], &self.names) else {
                continue;
            };
            self.push(&text[done..from]);
            self.linked(&text[from..to], target);
            done = to;
        }
        self.push(&text[done..]);
    }

    /// Inline code, which as a whole may name an artifact however it is written.
    pub(super) fn code(&mut self, text: &str) {
        let start = self.utf16;
        let (path, _) = parse(text.trim());
        let whole = named(path, &self.names).is_some() || path.contains(ARTIFACTS);
        match file(text.trim(), &self.names).filter(|_| whole) {
            Some(target) => self.linked(text.trim(), target),
            None => self.referenced(text),
        }
        self.span(start, self.utf16, SPAN_CODE, 0);
    }

    /// The file `written` names, as its name and its line.
    fn linked(&mut self, written: &str, target: String) {
        let (path, line) = parse(written);
        let folder = path.trim_end_matches('/').rfind('/').map_or(0, |at| at + 1);
        let start = self.utf16;
        self.push(&path[folder..]);
        if let Some(line) = line {
            self.push(":");
            self.push(line);
        }
        let target = self.target(target);
        self.span(start, self.utf16, SPAN_LINK, target);
        self.span(start, self.utf16, SPAN_PRESS, press(ACT_TARGET, target));
    }
}
