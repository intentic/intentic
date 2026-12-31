//! What a turn hands a person to open, under its last words: the documents it made or changed, the notes it wrote down
//! and the pictures it took (the web's `deliverables.ts`, `ChatTurnNotes.vue` and `shots.ts`; `fixtures/turn-files.json`
//! holds what all three read of the same rows).

use super::layout::Context;
use super::row::{PART_DOCUMENTS, PART_NOTED, PART_PICTURES, chevron, folds, glyph};
use crate::render::catalog as w;
use crate::render::words::Word;
use crate::render::{
    ACT_TARGET, ARTIFACTS, Builder, META, SPAN_BOLD, SPAN_PRESS, SPAN_SIZE, SPAN_TONE, TONE_LINK,
    TONE_MUTED, TONE_SUBTLE, artifact_path, press,
};
use crate::wire::transcript::{Role, Tool, ToolContent, ToolKind, ToolStatus, TranscriptRow};
use std::collections::HashSet;

/// A turn's files by their workspace paths, each list in the order they were last written or shown.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Files {
    pub documents: Vec<String>,
    /// The markdown it wrote, notes or not: nothing about a file says it is one ([`notes_among`]).
    pub markdown: Vec<String>,
    pub pictures: Vec<String>,
}

/// How many of a list stand before the rest fold.
const SHOWN: usize = 3;

struct Document {
    path: String,
    /// It counts for where it lies rather than for what kind it is.
    left: bool,
    /// The turn wrote it from nothing.
    whole: bool,
}

struct Write {
    path: String,
    deleted: bool,
    whole: bool,
}

/// What the turn `rows[start..end]` left.
pub fn files_of(rows: &[TranscriptRow], start: usize, end: usize) -> Files {
    let turn = &rows[start..end];
    let mut documents: Vec<Document> = Vec::new();
    let mut drawn = HashSet::new();
    let mut markdown: Vec<String> = Vec::new();
    for row in turn {
        let mut writes = Vec::new();
        if row.role == Role::Assistant {
            writes_of(row.tools.as_deref().unwrap_or_default(), &mut writes);
        }
        for write in writes {
            markdown.retain(|held| *held != write.path);
            if !write.deleted && extension(&write.path) == "md" {
                markdown.push(write.path.clone());
            }
            let before = position(&documents, &write.path).map(|at| documents.remove(at));
            let Some(kind) = kind_of(&write.path).filter(|_| !write.deleted) else {
                continue;
            };
            drawn.remove(&write.path);
            documents.push(Document {
                left: kind.left,
                whole: write.whole || before.is_some_and(|before| before.whole),
                path: write.path,
            });
        }
        // A page the answer shows drawn already.
        if let Some(shown) = page_source(row) {
            if let Some(at) = position(&documents, &shown) {
                documents.remove(at);
            }
            drawn.insert(shown);
        }
        for path in row.made.iter().flatten() {
            if kind_of(path).is_some()
                && position(&documents, path).is_none()
                && !drawn.contains(path)
            {
                documents.push(Document {
                    path: path.clone(),
                    left: true,
                    whole: false,
                });
            }
        }
    }
    let words = turn
        .iter()
        .rfind(|row| row.role == Role::Assistant && !row.text.trim().is_empty())
        .map_or("", |row| row.text.as_str());
    let pages: Vec<String> = documents
        .iter()
        .filter(|one| is_page(&one.path))
        .map(|one| one.path.clone())
        .collect();
    Files {
        documents: documents
            .into_iter()
            .filter(|one| {
                // The project's own source, which the turn touched on its way.
                !is_page(&one.path)
                    || one.left
                    || one.whole
                    || in_artifacts(&one.path)
                    || named(words, &one.path, &pages)
            })
            .map(|one| one.path)
            .collect(),
        markdown,
        pictures: pictures(rows, turn),
    }
}

/// The pictures the turn's calls showed, then those it left with no call showing them. None a person attached: the agent
/// reading one back is no picture of its own work.
fn pictures(rows: &[TranscriptRow], turn: &[TranscriptRow]) -> Vec<String> {
    let attached: HashSet<&String> = rows
        .iter()
        .flat_map(|row| row.attachments.iter().flatten())
        .collect();
    let mut shown = Vec::new();
    for row in turn {
        if row.role == Role::Assistant {
            shown_by(row.tools.as_deref().unwrap_or_default(), &mut shown);
        }
    }
    let mut files = HashSet::new();
    let mut found: Vec<String> = Vec::new();
    for (path, file) in shown {
        if attached.contains(&path) {
            continue;
        }
        files.insert(file);
        found.retain(|held| *held != path);
        found.push(path);
    }
    for path in turn.iter().flat_map(|row| row.made.iter().flatten()) {
        if is_left(path)
            && PICTURES.contains(&extension(path).as_str())
            && !files.contains(path)
            && !attached.contains(path)
            && !found.contains(path)
        {
            found.push(path.clone());
        }
    }
    found
}

/// Each picture a call showed, with the file it is of: the picture may be the sandbox's copy of it.
fn shown_by(tools: &[Tool], into: &mut Vec<(String, String)>) {
    for tool in tools {
        for content in tool.content.iter().flatten() {
            if let ToolContent::Image { path } = content {
                let of = tool.locations.iter().flatten().next();
                into.push((path.clone(), of.map_or(path, |of| &of.path).clone()));
            }
        }
        shown_by(tool.children.as_deref().unwrap_or_default(), into);
    }
}

/// What the settled calls wrote, a delegation's own right after the call that started them. An edit that failed wrote
/// nothing; a command's places are what the daemon found it wrote, so a failed one's count.
fn writes_of(tools: &[Tool], into: &mut Vec<Write>) {
    for tool in tools {
        let settled = tool.status == ToolStatus::Completed
            || tool.category == ToolKind::Execute && tool.status == ToolStatus::Failed;
        let writes = matches!(
            tool.category,
            ToolKind::Edit | ToolKind::Execute | ToolKind::Delete
        );
        if settled && writes {
            let diffs: Vec<(String, bool)> = tool
                .content
                .iter()
                .flatten()
                .filter(|_| tool.category == ToolKind::Edit)
                .filter_map(|content| match content {
                    ToolContent::Diff { path, old_text, .. } => {
                        Some((tidy(path), old_text.is_none()))
                    }
                    _ => None,
                })
                .collect();
            let located = tool.locations.iter().flatten().map(|at| tidy(&at.path));
            for path in located.chain(diffs.iter().map(|(path, _)| path.clone())) {
                if !outside(&path) {
                    into.push(Write {
                        deleted: tool.category == ToolKind::Delete,
                        whole: diffs.iter().any(|(whole, new)| *new && *whole == path),
                        path,
                    });
                }
            }
        }
        writes_of(tool.children.as_deref().unwrap_or_default(), into);
    }
}

fn position(documents: &[Document], path: &str) -> Option<usize> {
    documents.iter().position(|one| one.path == path)
}

/// The workspace file the page a row draws was built from.
fn page_source(row: &TranscriptRow) -> Option<String> {
    let drawn = row.page.as_ref().and_then(|page| page.get("source"));
    let asked = || {
        let ask = row.page_ask.as_ref()?;
        ask.payload.get("page")?.get("source")
    };
    drawn.or_else(asked)?.as_str().map(tidy)
}

/// Whether the closing words name a page: by its path, or by its file's name where no other page goes by it.
fn named(words: &str, path: &str, pages: &[String]) -> bool {
    let file = file_name(path);
    words.contains(path)
        || words.contains(file) && pages.iter().filter(|one| file_name(one) == file).count() == 1
}

/// A path as the workspace has it: `./` folded away, one in the artifacts folder read from whichever copy it was spelled.
fn tidy(path: &str) -> String {
    artifact_path(path)
        .or_else(|| path.strip_prefix("./"))
        .unwrap_or(path)
        .to_owned()
}

/// A path that leads out of the workspace, which nothing here opens.
fn outside(path: &str) -> bool {
    let bytes = path.as_bytes();
    let drive = bytes.len() > 2
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && matches!(bytes[2], b'/' | b'\\');
    drive
        || path.starts_with(['/', '\\', '~'])
        || path == ".."
        || path.starts_with("../")
        || path.starts_with("..\\")
}

fn in_artifacts(path: &str) -> bool {
    path.starts_with(ARTIFACTS)
}

/// A file an agent left in the artifacts folder, rather than one the sandbox files there itself (`isLeftArtifact`).
fn is_left(path: &str) -> bool {
    const FILED: &[&str] = &[
        "shown/",
        "browser/",
        "attachments/",
        "pages/",
        "subagents/",
        "runner/",
        "loops/",
        "acceptance/",
    ];
    path.strip_prefix(ARTIFACTS).is_some_and(|rest| {
        !rest.is_empty() && !FILED.iter().any(|folder| rest.starts_with(folder))
    })
}

/// Which of a turn's markdown are notes: those in the `folders` the sandbox keeps them in.
pub fn notes_among(markdown: &[String], folders: &[String]) -> Vec<String> {
    let kept = |path: &&String| {
        folders.iter().any(|folder| {
            path.strip_prefix(folder.as_str())
                .is_some_and(|rest| rest.starts_with('/'))
        })
    };
    markdown.iter().filter(kept).cloned().collect()
}

/// Whether some call in `rows` wrote markdown, so that where notes are kept is worth asking.
pub fn wrote_markdown(rows: &[TranscriptRow]) -> bool {
    rows.iter().any(|row| {
        let mut writes = Vec::new();
        writes_of(row.tools.as_deref().unwrap_or_default(), &mut writes);
        writes.iter().any(|write| extension(&write.path) == "md")
    })
}

fn is_page(path: &str) -> bool {
    matches!(extension(path).as_str(), "html" | "htm")
}

fn file_name(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

/// In lower case; empty for a dotfile or a name without one.
fn extension(path: &str) -> String {
    match file_name(path).rsplit_once('.') {
        Some((name, extension)) if !name.is_empty() => extension.to_lowercase(),
        _ => String::new(),
    }
}

/// What a listed file is.
struct Kind {
    word: &'static Word,
    /// Only where it lies makes it one: a table or a video in the code is a source like any other.
    left: bool,
    /// Handed over for use rather than reading: what a long list gives up first.
    material: bool,
}

const PICTURES: &[&str] = &["png", "jpg", "jpeg", "webp", "gif", "avif", "svg"];

/// The contract's `deliverableKindOf` and `leftKindOf`, without pictures, which have a list of their own.
fn kind_of(path: &str) -> Option<Kind> {
    let document = |word| Kind {
        word,
        left: false,
        material: false,
    };
    let left = |word, material| Kind {
        word,
        left: true,
        material,
    };
    let kind = match extension(path).as_str() {
        "docx" => document(&w::CHAT_CHAT_TURN_DELIVERABLES_WORD),
        "pptx" => document(&w::CHAT_CHAT_TURN_DELIVERABLES_SLIDES),
        "xlsx" => document(&w::CHAT_CHAT_TURN_DELIVERABLES_SHEET),
        "pdf" => document(&w::CHAT_CHAT_TURN_DELIVERABLES_PDF),
        "html" | "htm" => document(&w::CHAT_CHAT_TURN_DELIVERABLES_PAGE),
        "odt" => document(&w::CHAT_CHAT_TURN_DELIVERABLES_ODT),
        "ods" => document(&w::CHAT_CHAT_TURN_DELIVERABLES_ODS),
        "odp" => document(&w::CHAT_CHAT_TURN_DELIVERABLES_ODP),
        "rtf" => document(&w::CHAT_CHAT_TURN_DELIVERABLES_RTF),
        "md" | "markdown" => left(&w::CHAT_CHAT_TURN_DELIVERABLES_MARKDOWN, false),
        "csv" | "tsv" => left(&w::CHAT_CHAT_TURN_DELIVERABLES_TABLE, true),
        "mp4" | "webm" | "mov" | "mkv" => left(&w::CHAT_CHAT_TURN_DELIVERABLES_VIDEO, false),
        "mp3" | "wav" | "m4a" | "ogg" | "flac" => left(&w::CHAT_CHAT_TURN_DELIVERABLES_AUDIO, true),
        "zip" | "tgz" | "gz" | "xz" | "7z" | "tar" => {
            left(&w::CHAT_CHAT_TURN_DELIVERABLES_ARCHIVE, true)
        }
        "exe" | "msi" | "dmg" | "deb" | "rpm" | "appimage" | "apk" => {
            left(&w::CHAT_CHAT_TURN_DELIVERABLES_PROGRAM, true)
        }
        _ => return None,
    };
    (!kind.left || is_left(path)).then_some(kind)
}

/// The documents, the notes, then the pictures: a line each that opens it, those past the first few behind one that says
/// how many.
pub fn files(builder: &mut Builder, context: &Context) {
    let files = &context.files;
    list(builder, context, &files.documents, PART_DOCUMENTS, |path| {
        let icon = if extension(path) == "pdf" {
            glyph::FILE_PDF
        } else {
            glyph::FILE
        };
        (
            icon,
            file_name(path).to_owned(),
            kind_of(path).map(|kind| kind.word),
        )
    });
    list(builder, context, &context.notes, PART_NOTED, |path| {
        let word = &w::CHAT_CHAT_TURN_NOTES_NOTE;
        (glyph::BOOK, note_name(path), Some(word))
    });
    list(builder, context, &files.pictures, PART_PICTURES, |path| {
        let name = file_name(path);
        let name = name.rsplit_once('.').map_or(name, |(name, _)| name);
        (glyph::IMAGE, name.to_owned(), None)
    });
}

fn list(
    builder: &mut Builder,
    context: &Context,
    paths: &[String],
    part: u32,
    line: impl Fn(&str) -> (i32, String, Option<&'static Word>),
) {
    if paths.is_empty() {
        return;
    }
    builder.block(false);
    let all = context.is_open(part) || paths.len() <= SHOWN + 1;
    let shown: Vec<&String> = if all {
        paths.iter().collect()
    } else {
        headliners(paths)
    };
    for path in &shown {
        builder.line();
        let (icon, name, word) = line(path);
        let start = builder.utf16();
        builder.icon(icon, TONE_LINK);
        let at = builder.utf16();
        builder.push(&name);
        builder.span(at, builder.utf16(), SPAN_BOLD, 0);
        if let Some(word) = word {
            builder.push("  ");
            builder.styled_say(word, TONE_SUBTLE);
        }
        let target = builder.target(format!("file:{path}"));
        builder.span(
            start,
            builder.utf16(),
            SPAN_PRESS,
            press(ACT_TARGET, target),
        );
        builder.span(start, builder.utf16(), SPAN_SIZE, META);
        builder.hung(start, 2);
    }
    if all {
        return;
    }
    builder.push("\n");
    let start = builder.utf16();
    builder.push("+");
    builder.number((paths.len() - shown.len()) as i64);
    builder.push(" ");
    chevron(builder, false);
    builder.span(start, builder.utf16(), SPAN_TONE, TONE_MUTED);
    builder.span(start, builder.utf16(), SPAN_SIZE, META);
    folds(builder, start, part);
}

/// The few most worth seeing, in the turn's order: what is read before what is only taken, the last before the rest.
fn headliners(paths: &[String]) -> Vec<&String> {
    let material = |path: &str| kind_of(path).is_some_and(|kind| kind.material);
    let mut best: Vec<usize> = (0..paths.len()).rev().collect();
    best.sort_by_key(|&at| material(&paths[at]));
    best.truncate(SHOWN);
    best.sort_unstable();
    best.into_iter().map(|at| &paths[at]).collect()
}

/// A note's file name in words (`noteNameOf`).
fn note_name(path: &str) -> String {
    let file = file_name(path);
    let stem = &file[..file.len() - ".md".len()];
    let words = stem
        .split(['-', '_'])
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let words = words.trim();
    let mut chars = words.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().chain(chars).collect(),
        None => String::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(serde::Deserialize)]
    struct Case {
        name: String,
        rows: Vec<TranscriptRow>,
        documents: Vec<String>,
        markdown: Vec<String>,
        pictures: Vec<String>,
    }

    #[test]
    fn a_turn_leaves_what_the_web_lists() {
        #[derive(serde::Deserialize)]
        struct Fixture {
            notes: Vec<String>,
            cases: Vec<Case>,
        }
        let fixture: Fixture =
            serde_json::from_str(include_str!("../../fixtures/turn-files.json")).unwrap();
        for case in fixture.cases {
            let read = files_of(&case.rows, 0, case.rows.len());
            assert_eq!(read.documents, case.documents, "{}", case.name);
            assert_eq!(read.markdown, case.markdown, "{}", case.name);
            assert_eq!(read.pictures, case.pictures, "{}", case.name);
            let notes = notes_among(&read.markdown, &fixture.notes);
            assert!(notes.iter().all(|note| note.starts_with("docs/notes/")));
        }
        assert_eq!(
            note_name("docs/notes/list_that-follows.md"),
            "List that follows"
        );
    }

    #[test]
    fn a_long_list_keeps_what_is_read_and_folds_what_is_taken() {
        let paths: Vec<String> = ["a.csv", "b.pdf", "c.pdf", "d.zip", "e.md", "f.csv"]
            .iter()
            .map(|name| format!("{ARTIFACTS}x/{name}"))
            .collect();
        let shown: Vec<&str> = headliners(&paths)
            .iter()
            .map(|path| file_name(path))
            .collect();
        assert_eq!(shown, ["b.pdf", "c.pdf", "e.md"]);
    }
}
