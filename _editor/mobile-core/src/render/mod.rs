//! Text turned into what a text view draws: one string and its styles as flat `[start, end, kind, arg]` quads, offsets
//! in UTF-16 code units (what a Kotlin `String` and a Swift `NSString` index by). Markdown is parsed with
//! pulldown-cmark, fenced code is highlighted with syntect, and wide tables of words read row by row. A row assembler
//! (a transcript row, a board card) appends its own pieces to a [`Builder`] around the markdown it renders.

use crate::wire::transcript::NamedArtifact;
use pulldown_cmark::{
    CodeBlockKind, Event, HeadingLevel, Options, Parser, Tag, TagEnd, TextMergeWithOffset,
};
use std::sync::OnceLock;
use syntect::easy::HighlightLines;
use syntect::highlighting::{
    Color, HighlightState, ScopeSelectors, StyleModifier, Theme, ThemeItem, ThemeSettings,
};
use syntect::parsing::{ParseState, SyntaxSet};

#[rustfmt::skip]
pub mod catalog;
mod refs;
pub(crate) use refs::{ARTIFACTS, artifact_path};
pub mod settled;
pub mod words;

// The span kinds. The app's `Spans.kt` holds the same numbers; change both together.
pub const SPAN_BOLD: i32 = 1;
pub const SPAN_ITALIC: i32 = 2;
/// Inline code, on the wash the app gives it in each look.
pub const SPAN_CODE: i32 = 3;
/// A fenced code block's lines, on the well the app gives them in each look.
pub const SPAN_BLOCK: i32 = 4;
// 5 was a literal foreground colour, which code no longer carries (`SPAN_SYNTAX`).
pub const SPAN_LINK: i32 = 6;
/// `arg` is the heading level, 1 to 6.
pub const SPAN_HEADING: i32 = 7;
/// A table, drawn monospace so its padded columns line up.
pub const SPAN_TABLE: i32 = 8;
/// A tool call's line; `arg` is 0 while it runs, 1 once done.
pub const SPAN_TOOL: i32 = 9;
pub const SPAN_STRIKE: i32 = 10;
pub const SPAN_QUOTE: i32 = 11;
/// A one-line summary of the agent's reasoning, drawn muted and italic.
pub const SPAN_THINKING: i32 = 12;
/// A checklist item; `arg` is 0 pending, 1 in progress, 2 done.
pub const SPAN_TODO: i32 = 13;
/// Secondary text: a notice, an answered card, a file a prompt carried.
pub const SPAN_MUTED: i32 = 14;
/// A card's title line.
pub const SPAN_TITLE: i32 = 15;
/// A range a tap acts on; `arg` is `press(action, value)`: an `ACT_*` and what it acts on.
pub const SPAN_PRESS: i32 = 16;
/// One of the web's glyphs, drawn over the one placeholder character it covers; `arg` is `glyph | tone << 8`.
pub const SPAN_ICON: i32 = 17;
/// Text in one of the theme's inks; `arg` is a `TONE_*`.
pub const SPAN_TONE: i32 = 18;
/// Text at `arg` percent of the row's size: the web's meta tier.
pub const SPAN_SIZE: i32 = 19;
/// The code face, with no background: a path, a command.
pub const SPAN_MONO: i32 = 20;
/// The lines it covers start `arg` sp in: what a row's opened material hangs from.
pub const SPAN_INDENT: i32 = 21;
/// A tool's output: monospace on the theme's inset, scrolled sideways rather than wrapped, like a code block.
pub const SPAN_OUTPUT: i32 = 22;
/// A line of a diff; `arg` is 1 added, 2 removed.
pub const SPAN_DIFF: i32 = 23;
/// Text pushed to the far edge of its line, after the tab the row put before it: a tool's "3 matches".
pub const SPAN_END: i32 = 24;
/// A token of highlighted code; `arg` is its role, a `SYNTAX_*`, which the app draws in that look's colour for it.
pub const SPAN_SYNTAX: i32 = 25;
/// The row opens on another day than the one before it: over all its text, and `arg` is that day, counted from the epoch
/// at the phone's offset. The app draws the date above the row, in its own words for one.
pub const SPAN_DAY: i32 = 26;
/// A prompt's own words, apart from its files, notes and clock: what the app pins above the turn.
pub const SPAN_SAID: i32 = 27;
/// Wrapped lines stand under their words, past the mark at the start. `arg` is a [`hang`].
pub const SPAN_HANG: i32 = 28;
/// The steps above a card or page, followed by a newline before its frame.
pub const SPAN_LEAD: i32 = 29;
/// The row opens a new topic: over all its text. The app draws a line above the row, over its date, in its own words for
/// one.
pub const SPAN_TOPIC: i32 = 30;
/// The row is of a topic the conversation has left, which the app draws faded: over all its text.
pub const SPAN_PAST: i32 = 31;

// What a code token is (`SPAN_SYNTAX`'s `arg`): the approved mock's `.code` classes (keyword, string, function, number)
// and the web's comment. Roles rather than colours, so the app paints them per look and a look change renders nothing
// again. Anything else in a block keeps the text's own ink, as the mock leaves it. The app's `Spans.kt` holds the same.
pub const SYNTAX_KEYWORD: i32 = 1;
pub const SYNTAX_STRING: i32 = 2;
pub const SYNTAX_FUNCTION: i32 = 3;
pub const SYNTAX_NUMBER: i32 = 4;
pub const SYNTAX_COMMENT: i32 = 5;

/// The TextMate scopes each role covers, as selectors over syntect's grammars. An operator (`=`, `=>`) is a keyword's
/// scope there but plain text in the mock and on the web (light-plus), so it is left out.
const SYNTAX_SCOPES: [(i32, &str); 5] = [
    (SYNTAX_COMMENT, "comment"),
    (SYNTAX_STRING, "string"),
    (SYNTAX_NUMBER, "constant.numeric"),
    (
        SYNTAX_FUNCTION,
        "entity.name.function, support.function, variable.function",
    ),
    (
        SYNTAX_KEYWORD,
        "keyword - keyword.operator, storage, constant.language, variable.language",
    ),
];

// What a press does (`SPAN_PRESS`'s action). The app's `Spans.kt` holds the same numbers.
/// Opens or folds part `value` of the row (`Request::Fold`).
pub const ACT_FOLD: i32 = 1;
/// Goes where the row's target `value` says (`Core.rowTarget`): a web address, `file:<path>`, `agent:<id>`.
pub const ACT_TARGET: i32 = 2;
/// Shows every run's steps (`value` 1), or folds them all again (0): the app's own setting, sent as `RowSettings`.
pub const ACT_STEPS: i32 = 3;

/// A press span's `arg`.
pub const fn press(action: i32, value: i32) -> i32 {
    (action << 16) | (value & 0xFFFF)
}

/// A line starts `lead` sp in, with `above` sp over it. Its mark occupies `column` sp up to a tab, or the first `marks` characters.
pub const fn hang(lead: i32, column: i32, above: i32, marks: i32) -> i32 {
    lead | (column << 8) | (above << 16) | (marks << 24)
}

// Room between blocks, in percent of a line.
pub const ROOM: i32 = 55;
pub const ROOM_LIST: i32 = 38;
pub const ROOM_SECTION: i32 = 105;
pub const ROOM_HEADING: i32 = 90;
pub const ROOM_LEAD: i32 = 75;
pub const ROOM_UNDER: i32 = 30;

// The theme's inks (`SPAN_TONE`, and an icon's colour).
pub const TONE_CONTENT: i32 = 0;
pub const TONE_MUTED: i32 = 1;
pub const TONE_SUBTLE: i32 = 2;
pub const TONE_ACCENT: i32 = 3;
pub const TONE_LINK: i32 = 4;
pub const TONE_DANGER: i32 = 5;
pub const TONE_SUCCESS: i32 = 6;
pub const TONE_WARNING: i32 = 7;

/// The web's meta tier (`text-2xs` under a `text-sm` answer): a tool line, a notice, a checklist.
pub const META: i32 = 87;
/// What an icon stands on: U+FFFC, which a text view draws nothing for unless a span replaces it.
pub const GLYPH_PLACE: &str = "\u{FFFC}";

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Rendered {
    pub text: String,
    pub spans: Vec<i32>,
    /// Where the row's `ACT_TARGET` presses go, by index: empty, and unallocated, for a row with none.
    pub targets: Vec<String>,
}

struct Highlighting {
    syntaxes: SyntaxSet,
    theme: Theme,
}

static HIGHLIGHTING: OnceLock<Highlighting> = OnceLock::new();

fn highlighting() -> &'static Highlighting {
    HIGHLIGHTING.get_or_init(|| Highlighting {
        syntaxes: SyntaxSet::load_defaults_newlines(),
        theme: roles(),
    })
}

/// A theme whose every "colour" is a role: its red channel is the `SYNTAX_*` a token's scopes select, zero for none.
fn roles() -> Theme {
    let role = |role: i32| Color {
        r: role as u8,
        g: 0,
        b: 0,
        a: 0xFF,
    };
    Theme {
        settings: ThemeSettings {
            foreground: Some(role(0)),
            ..ThemeSettings::default()
        },
        scopes: SYNTAX_SCOPES
            .iter()
            .map(|&(kind, scopes)| ThemeItem {
                scope: scopes.parse::<ScopeSelectors>().unwrap_or_default(),
                style: StyleModifier {
                    foreground: Some(role(kind)),
                    background: None,
                    font_style: None,
                },
            })
            .collect(),
        ..Theme::default()
    }
}

/// Loads the grammars, tens of milliseconds the first row with code would otherwise pay. The app calls it on a
/// background thread as it starts.
pub fn warm() {
    let _ = highlighting();
    // Compiles the grammar most of a transcript's code is in, which the first screen's rows would otherwise wait on.
    let _ = markdown("```ts\nexport const a = async (b: string) => b;\n```\n");
}

/// Text and spans being assembled; `utf16` is the text's length in UTF-16 units, where the next span starts.
#[derive(Default)]
pub struct Builder {
    text: String,
    utf16: usize,
    spans: Vec<i32>,
    open: Vec<(i32, usize, i32)>,
    targets: Vec<String>,
    /// What the words are known to name, by the name they use for it ([`Builder::name`]).
    names: Vec<NamedArtifact>,
}

impl Builder {
    pub fn with_capacity(bytes: usize) -> Self {
        Builder {
            text: String::with_capacity(bytes),
            ..Builder::default()
        }
    }

    pub fn utf16(&self) -> usize {
        self.utf16
    }

    pub fn finish(self) -> Rendered {
        Rendered {
            text: self.text,
            spans: self.spans,
            targets: self.targets,
        }
    }

    /// Whether nothing has been written yet.
    pub fn is_empty(&self) -> bool {
        self.text.is_empty()
    }

    /// `piece` under one span.
    pub fn styled(&mut self, piece: &str, kind: i32, arg: i32) {
        let start = self.utf16;
        self.push(piece);
        self.span(start, self.utf16, kind, arg);
    }

    /// `piece` in a tone.
    pub fn toned(&mut self, piece: &str, tone: i32) {
        self.styled(piece, SPAN_TONE, tone);
    }

    /// One line of plain words with `code` in backticks, as an agent writes a card's title.
    pub fn coded(&mut self, line: &str) {
        let mut rest = line;
        while let Some(start) = rest.find('`') {
            let inside = &rest[start + 1..];
            let Some(len) = inside.find('`').filter(|len| *len > 0) else {
                break;
            };
            self.push(&rest[..start]);
            self.styled(&inside[..len], SPAN_CODE, 0);
            rest = &inside[len + 1..];
        }
        self.push(rest);
    }

    /// Glyph `glyph` in `tone`, and a space after it.
    pub fn icon(&mut self, glyph: i32, tone: i32) {
        self.styled(GLYPH_PLACE, SPAN_ICON, glyph | (tone << 8));
        self.push(" ");
    }

    /// A target an `ACT_TARGET` press goes to, by the index the press names.
    pub fn target(&mut self, target: String) -> i32 {
        self.targets.push(target);
        (self.targets.len() - 1) as i32
    }

    /// `piece` (assembled apart, as a card's body is to measure it first) after what is here, its lines hung `indent` sp
    /// in, its links and presses still naming its own targets.
    pub fn append(&mut self, piece: Rendered, indent: i32) {
        let base = self.utf16 as i32;
        let targets = self.targets.len() as i32;
        let start = self.utf16;
        self.push(&piece.text);
        for quad in piece.spans.chunks(4) {
            let arg = match quad[2] {
                SPAN_LINK => quad[3] + targets,
                SPAN_PRESS if quad[3] >> 16 == ACT_TARGET => {
                    press(ACT_TARGET, (quad[3] & 0xFFFF) + targets)
                }
                _ => quad[3],
            };
            self.spans
                .extend_from_slice(&[quad[0] + base, quad[1] + base, quad[2], arg]);
        }
        self.targets.extend(piece.targets);
        if indent > 0 {
            self.span(start, self.utf16, SPAN_INDENT, indent);
        }
    }

    /// Ends the line, unless the text already ends one (or is empty).
    pub fn line(&mut self) {
        if !self.text.is_empty() && !self.text.ends_with('\n') {
            self.push("\n");
        }
    }

    /// Takes back the space an icon put after itself where nothing follows it.
    pub fn trim_space(&mut self) {
        if self.text.ends_with(' ') {
            self.text.pop();
            self.utf16 -= 1;
            let end = self.utf16 as i32;
            for quad in self.spans.chunks_mut(4) {
                quad[1] = quad[1].min(end);
            }
        }
    }

    /// Takes back a tab the row put before a far-edge phrase it then had none for.
    pub fn trim_tab(&mut self) {
        if self.text.ends_with('\t') {
            self.text.pop();
            self.utf16 -= 1;
        }
    }

    /// Takes back the line ends the text finishes on, ending every span at the text's new end.
    pub fn trim_newlines(&mut self) {
        self.trim_from(0);
    }

    /// [`Builder::trim_newlines`] where only the spans from `first` on can reach past the text's new end.
    fn trim_from(&mut self, first: usize) {
        let kept = self.text.trim_end_matches('\n').len();
        let cut = self.text.len() - kept;
        if cut == 0 {
            return;
        }
        self.text.truncate(kept);
        self.utf16 -= cut;
        let end = self.utf16 as i32;
        let mut to = first;
        for from in (first..self.spans.len()).step_by(4) {
            self.spans[from + 1] = self.spans[from + 1].min(end);
            if self.spans[from + 1] > self.spans[from] {
                self.spans.copy_within(from..from + 4, to);
                to += 4;
            }
        }
        self.spans.truncate(to);
    }

    pub fn push(&mut self, piece: &str) {
        self.text.push_str(piece);
        self.utf16 += piece.encode_utf16().count();
    }

    pub fn span(&mut self, start: usize, end: usize, kind: i32, arg: i32) {
        if end > start {
            self.spans
                .extend_from_slice(&[start as i32, end as i32, kind, arg]);
        }
    }

    /// A code token from `start` to here in `role` (none for 0): one span with the token before it where the two touch
    /// in the same role, so a run of a keyword's pieces is one span.
    fn syntax(&mut self, start: usize, role: i32) {
        if role == 0 || self.utf16 <= start {
            return;
        }
        let at = self.spans.len();
        if at >= 4
            && self.spans[at - 2] == SPAN_SYNTAX
            && self.spans[at - 1] == role
            && self.spans[at - 3] == start as i32
        {
            self.spans[at - 3] = self.utf16 as i32;
            return;
        }
        self.span(start, self.utf16, SPAN_SYNTAX, role);
    }

    fn open(&mut self, kind: i32, arg: i32) {
        self.open.push((kind, self.utf16, arg));
    }

    fn close(&mut self, kind: i32) {
        if let Some(at) = self.open.iter().rposition(|(open, _, _)| *open == kind) {
            let (kind, start, arg) = self.open.remove(at);
            self.span(start, self.utf16, kind, arg);
        }
    }

    /// Starts a block on its own line. List items follow one another without a blank line.
    pub fn block(&mut self, tight: bool) {
        if tight { self.line() } else { self.room(ROOM) }
    }

    /// Keep a blank line when copied, but draw it smaller, especially under a heading.
    pub fn room(&mut self, room: i32) {
        if self.is_empty() || self.text.ends_with("\n\n") {
            return;
        }
        let room = if self.headed() { ROOM_UNDER } else { room };
        self.line();
        self.styled("\n", SPAN_SIZE, room);
    }

    fn headed(&self) -> bool {
        let [.., start, end, kind, _] = self.spans[..] else {
            return false;
        };
        if !matches!(kind, SPAN_HEADING | SPAN_TITLE | SPAN_BOLD) {
            return false;
        }
        // A label's colon may be outside the bold.
        if end as usize != self.utf16
            && !(self.text.ends_with(':') && end as usize + 1 == self.utf16)
        {
            return false;
        }
        kind != SPAN_BOLD
            || self
                .text
                .rsplit('\n')
                .next()
                .unwrap_or("")
                .encode_utf16()
                .count()
                == self.utf16 - start as usize
    }

    pub fn hung(&mut self, start: usize, marks: i32) {
        self.span(start, self.utf16, SPAN_HANG, hang(0, 0, 0, marks));
    }

    fn place(&self) -> Place {
        Place {
            byte: self.text.len(),
            at: self.utf16,
        }
    }

    /// A break inside a list item starts the next line under the words.
    fn item(&mut self, from: Place, lead: i32, column: i32, above: i32) {
        if from.byte >= self.text.len() {
            return;
        }
        let first = self.text[from.byte..].split('\n').next().unwrap_or("");
        let end = from.at + first.encode_utf16().count();
        self.span(from.at, end, SPAN_HANG, hang(lead, column, above, 0));
        self.span(end + 1, self.utf16, SPAN_HANG, hang(lead + column, 0, 0, 0));
    }
}

#[derive(Clone, Copy)]
struct Place {
    byte: usize,
    at: usize,
}

/// How long the web address at the start of `text` is, `host` being where its host starts: up to white space or what an
/// address is quoted with, and before the punctuation that ends a sentence. `None` for a scheme with no host after it.
fn address(text: &str, host: usize) -> Option<usize> {
    let mut end = host;
    // An address in brackets is a host (`http://[::1]:8080`).
    if let Some(inside) = text[host..].strip_prefix('[') {
        let close = inside
            .find(|c: char| !(c.is_ascii_hexdigit() || matches!(c, ':' | '.')))
            .filter(|&close| inside[close..].starts_with(']'))?;
        end += close + 2;
    }
    end += text[end..]
        .find(|c: char| c.is_whitespace() || matches!(c, '<' | '>' | '"' | '`' | '[' | ']'))
        .unwrap_or(text.len() - end);
    // Punctuation that ends a sentence ends the address too.
    let end = text[..end]
        .trim_end_matches(['.', ',', ';', ':', '!', '?', ')', '\''])
        .len();
    (end > host).then_some(end)
}

impl Builder {
    /// `text`, with each bare web address in it a link, as the web's markdown makes one.
    pub fn linkified(&mut self, text: &str) {
        self.addresses(text, false);
    }

    /// [`Builder::linkified`], the paths between them links too where the words are an agent's.
    fn addresses(&mut self, text: &str, paths: bool) {
        let mut done = 0;
        let mut at = 0;
        while let Some(found) = text[at..].find("http") {
            let from = at + found;
            let rest = &text[from..];
            let Some(host) = ["https://", "http://"]
                .iter()
                .find(|scheme| rest.starts_with(**scheme))
                .map(|scheme| scheme.len())
            else {
                at = from + 4;
                continue;
            };
            let Some(end) = address(rest, host) else {
                at = from + host;
                continue;
            };
            self.between(&text[done..from], paths);
            let target = self.target(rest[..end].to_owned());
            let start = self.utf16;
            self.push(&rest[..end]);
            self.span(start, self.utf16, SPAN_LINK, target);
            self.span(start, self.utf16, SPAN_PRESS, press(ACT_TARGET, target));
            done = from + end;
            at = done;
        }
        self.between(&text[done..], paths);
    }

    fn between(&mut self, text: &str, paths: bool) {
        if paths {
            self.referenced(text);
        } else {
            self.push(text);
        }
    }
}

fn level(heading: HeadingLevel) -> i32 {
    match heading {
        HeadingLevel::H1 => 1,
        HeadingLevel::H2 => 2,
        HeadingLevel::H3 => 3,
        HeadingLevel::H4 => 4,
        HeadingLevel::H5 => 5,
        HeadingLevel::H6 => 6,
    }
}

fn language(fence: &str) -> &str {
    // syntect's bundled grammars have no TypeScript; its JavaScript grammar reads the fixture's code the same way.
    match fence {
        "ts" | "tsx" | "typescript" => "js",
        "" => "txt",
        other => other,
    }
}

/// Where the reading of a code block is at between two of its lines.
#[derive(Debug, Clone, PartialEq)]
struct CodeInk {
    highlight: HighlightState,
    parse: ParseState,
}

// SAFETY: a parse state keeps the groups of the matches that opened its contexts, whose Oniguruma regions are plain memory
// each of them owns alone: no thread's in particular, and only read through a shared reference. Oniguruma's bindings say
// so of a compiled regex and not of a region.
unsafe impl Send for CodeInk {}
unsafe impl Sync for CodeInk {}

impl CodeInk {
    fn new(fence: &str) -> CodeInk {
        let highlighting = highlighting();
        let syntax = highlighting
            .syntaxes
            .find_syntax_by_token(language(fence))
            .unwrap_or_else(|| highlighting.syntaxes.find_syntax_plain_text());
        let (highlight, parse) = HighlightLines::new(syntax, &highlighting.theme).state();
        CodeInk { highlight, parse }
    }
}

impl Builder {
    /// More of a code block's `text`, whole lines but for the block's last, coloured on from where `ink` is.
    fn code_lines(&mut self, ink: &mut CodeInk, text: &str) {
        if text.is_empty() {
            return;
        }
        let highlighting = highlighting();
        let mut lines = HighlightLines::from_state(
            &highlighting.theme,
            ink.highlight.clone(),
            ink.parse.clone(),
        );
        for line in syntect::util::LinesWithEndings::from(text) {
            match lines.highlight_line(line, &highlighting.syntaxes) {
                Ok(ranges) => {
                    for (style, piece) in ranges {
                        let from = self.utf16;
                        self.push(piece);
                        self.syntax(from, i32::from(style.foreground.r));
                    }
                }
                Err(_) => self.push(line),
            }
        }
        (ink.highlight, ink.parse) = lines.state();
    }

    /// Ends the code block that began at `start`, its spans from `spans` on.
    fn end_code(&mut self, start: usize, spans: usize) {
        // The last line's colour runs over the newline that is not drawn.
        self.trim_from(spans);
        self.span(start, self.utf16, SPAN_BLOCK, 0);
    }
}

fn code_block(builder: &mut Builder, fence: &str, code: &str) {
    let (start, spans) = (builder.utf16, builder.spans.len());
    builder.code_lines(&mut CodeInk::new(fence), code);
    builder.end_code(start, spans);
}

/// The longest a table is drawn with its columns lined up. One long cell sets the width of every row, so a table of that
/// cell and many short rows would be many times what was written.
const ALIGNED: usize = 1 << 20;

/// How deep a list's items are still set further in: a line of ten thousand markers is a list ten thousand deep.
const DEEPEST: usize = 8;
const ITEM_ABOVE: i32 = 4;

fn mark_room(number: Option<u64>) -> i32 {
    if number.is_some() { 22 } else { 16 }
}

fn lead(lists: &[Option<u64>]) -> i32 {
    lists.iter().take(DEEPEST).copied().map(mark_room).sum()
}

fn is_label(text: &str) -> bool {
    let line = text.trim_end_matches(|c: char| c.is_ascii_whitespace() || c == ':');
    line.len() >= 5
        && line.starts_with("**")
        && line[2..].find("**") == Some(line.len() - 4)
        && !line.contains('\n')
}

/// Whether `text` holds words read from the right: Hebrew, Arabic and the scripts beside them.
fn from_the_right(text: &str) -> bool {
    text.chars().any(|c| {
        matches!(c, '\u{590}'..='\u{8FF}' | '\u{FB1D}'..='\u{FDFF}' | '\u{FE70}'..='\u{FEFE}'
            | '\u{10800}'..='\u{10FFF}' | '\u{1E800}'..='\u{1EFFF}')
    })
}

/// Measure the plain words first. Only records keep their inline styles and links.
#[derive(Default)]
struct Cell<'a> {
    words: String,
    inline: Vec<Event<'a>>,
}

const ACROSS: usize = 44;
const WORDY: usize = 20;

fn table(builder: &mut Builder, rows: Vec<Vec<Cell>>) {
    let columns = rows.iter().map(Vec::len).max().unwrap_or(0);
    let mut widths = vec![0usize; columns];
    for row in &rows {
        for (column, cell) in row.iter().enumerate() {
            widths[column] = widths[column].max(cell.words.chars().count());
        }
    }
    let across = widths.iter().sum::<usize>();
    let width = across + 3 * columns.saturating_sub(1);
    if width > ACROSS && widths.iter().any(|w| *w > WORDY) && rows.len() > 1 && columns > 1 {
        records(builder, rows);
        return;
    }
    let aligned = across.saturating_mul(rows.len()) <= ALIGNED;
    // End the run of right-to-left words between cells so each stays in its own column.
    let gap = if rows
        .iter()
        .flatten()
        .any(|cell| from_the_right(&cell.words))
    {
        "  \u{200E} "
    } else {
        "   "
    };
    let start = builder.utf16;
    for (index, row) in rows.iter().enumerate() {
        let line_start = builder.utf16;
        for (column, width) in widths.iter().enumerate() {
            if column > 0 {
                builder.push(gap);
            }
            let cell = row.get(column).map_or("", |cell| cell.words.as_str());
            builder.push(cell);
            if aligned && column + 1 < columns {
                builder.push(&" ".repeat(width - cell.chars().count()));
            }
        }
        if index == 0 {
            builder.span(line_start, builder.utf16, SPAN_BOLD, 0);
            builder.push("\n");
            builder.toned(&"─".repeat(width), TONE_SUBTLE);
        }
        if index + 1 < rows.len() {
            builder.push("\n");
        }
    }
    builder.span(start, builder.utf16, SPAN_TABLE, 0);
}

/// Wide sentences read down the page. A pair of column names needs saying only once.
fn records(builder: &mut Builder, rows: Vec<Vec<Cell>>) {
    let mut rows = rows.into_iter();
    let Some(header) = rows.next() else { return };
    let pairs = header.len() == 2;
    if pairs {
        let at = builder.utf16;
        builder.push(&header[0].words);
        if !header[0].words.is_empty() && !header[1].words.is_empty() {
            builder.push(" → ");
        }
        builder.push(&header[1].words);
        builder.span(at, builder.utf16, SPAN_TONE, TONE_MUTED);
        builder.span(at, builder.utf16, SPAN_SIZE, META);
    }
    for (index, row) in rows.enumerate() {
        builder.room(if index == 0 { ROOM_UNDER } else { ROOM_LIST });
        for (column, cell) in row.into_iter().enumerate() {
            if column > 0 {
                if cell.words.is_empty() {
                    continue;
                }
                builder.line();
                if !pairs && !header[column].words.is_empty() {
                    builder.toned(&header[column].words, TONE_MUTED);
                    builder.toned(": ", TONE_MUTED);
                }
            }
            let at = builder.utf16;
            builder.inline(cell.inline);
            if column == 0 {
                builder.span(at, builder.utf16, SPAN_BOLD, 0);
            }
        }
    }
}

/// `text` as one string and its spans.
pub fn markdown(text: &str) -> Rendered {
    let mut builder = Builder::with_capacity(text.len() + 64);
    builder.markdown(text);
    builder.finish()
}

/// Whether `event` is part of a run of words, rather than a block or an edge of one.
fn is_words(event: &Event) -> bool {
    use Tag::{Emphasis, Image, Link, Strikethrough, Strong};
    matches!(
        event,
        Event::Text(_)
            | Event::TaskListMarker(_)
            | Event::Code(_)
            | Event::InlineHtml(_)
            | Event::SoftBreak
            | Event::HardBreak
            | Event::Start(Emphasis | Strong | Strikethrough | Link { .. } | Image { .. })
            | Event::End(
                TagEnd::Emphasis
                    | TagEnd::Strong
                    | TagEnd::Strikethrough
                    | TagEnd::Link
                    | TagEnd::Image
            )
    )
}

impl Builder {
    /// Appends `text`, parsed as markdown, starting a block of its own if anything came before it.
    pub fn markdown(&mut self, text: &str) {
        self.blocks(text, None);
    }

    /// [`Builder::markdown`] of a `text` that may start at the next item of a list begun before it, whose number `list`
    /// holds unless it is one of bullets. Returns the number the last list's next item would have.
    fn blocks(&mut self, text: &str, mut list: Option<Option<u64>>) -> Option<u64> {
        let mut next = None;
        let mut lists = Vec::new();
        let mut above = ITEM_ABOVE;
        let mut marker = None;
        let options =
            Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH | Options::ENABLE_TASKLISTS;
        // The parser cuts text at every character that might have started something, inside addresses too.
        let mut events =
            TextMergeWithOffset::new(Parser::new_ext(text, options).into_offset_iter()).peekable();
        while let Some((event, range)) = events.next() {
            match event {
                Event::Start(Tag::List(first)) => {
                    let number = list.take().unwrap_or_else(|| {
                        if lists.is_empty() {
                            self.room(ROOM_LIST);
                            above = 0;
                        }
                        first
                    });
                    lists.push(number);
                    continue;
                }
                Event::End(TagEnd::List(_)) => {
                    next = lists.pop().flatten();
                    marker = None;
                    continue;
                }
                Event::Start(Tag::Item) => {
                    self.line();
                    let line = self.place();
                    let depth = lists.len();
                    let Some((number, outer)) = lists.split_last_mut() else {
                        continue;
                    };
                    if let Some(n) = number {
                        self.push(&format!("{n}.\t"));
                        *n += 1;
                    } else {
                        self.push(if depth % 2 == 1 { "•\t" } else { "◦\t" });
                    }
                    // An empty item still has its mark. Extend the span when its words come.
                    self.item(line, lead(outer), mark_room(*number), above);
                    marker = Some((line, above));
                    above = ITEM_ABOVE;
                    continue;
                }
                Event::Start(Tag::BlockQuote(_)) => {
                    if marker.is_none() {
                        self.block(!lists.is_empty());
                    }
                    self.open(SPAN_QUOTE, 0);
                    continue;
                }
                Event::End(TagEnd::BlockQuote(_)) => {
                    self.close(SPAN_QUOTE);
                    continue;
                }
                Event::Rule => {
                    self.block(false);
                    self.push("———");
                    marker = None;
                    continue;
                }
                Event::Start(
                    Tag::Paragraph
                    | Tag::Heading { .. }
                    | Tag::HtmlBlock
                    | Tag::Table(_)
                    | Tag::CodeBlock(_),
                ) => {}
                _ if is_words(&event) => {}
                _ => continue,
            }

            let item = if let Some((number, outer)) = lists.split_last() {
                if let Some((line, above)) = marker.take() {
                    self.spans.truncate(self.spans.len() - 4);
                    Some((line, lead(outer), mark_room(*number), above))
                } else {
                    self.line();
                    Some((self.place(), lead(&lists), 0, ITEM_ABOVE))
                }
            } else {
                self.room(match event {
                    Event::Start(Tag::Heading { level, .. }) if level < HeadingLevel::H3 => {
                        ROOM_SECTION
                    }
                    Event::Start(Tag::Heading { .. }) => ROOM_HEADING,
                    Event::Start(Tag::Paragraph) if is_label(&text[range.clone()]) => ROOM_LEAD,
                    _ => ROOM,
                });
                None
            };
            match event {
                Event::Start(Tag::CodeBlock(kind)) => {
                    self.line();
                    let fence = match &kind {
                        CodeBlockKind::Fenced(fence) => {
                            fence.split_whitespace().next().unwrap_or("")
                        }
                        CodeBlockKind::Indented => "",
                    };
                    let mut body = String::new();
                    for (event, _) in events.by_ref() {
                        match event {
                            Event::Text(text) => body.push_str(&text),
                            Event::End(TagEnd::CodeBlock) => break,
                            _ => {}
                        }
                    }
                    code_block(self, fence, &body);
                }
                Event::Start(Tag::HtmlBlock) => {
                    for (event, _) in events.by_ref() {
                        match event {
                            Event::Html(text) => self.push(&text),
                            Event::End(TagEnd::HtmlBlock) => break,
                            _ => {}
                        }
                    }
                    self.trim_newlines();
                }
                Event::Start(Tag::Table(_)) => {
                    self.line();
                    let mut rows = Vec::new();
                    let mut cell = Cell::default();
                    let mut unfinished = false;
                    for (event, source) in events.by_ref() {
                        match event {
                            Event::Start(Tag::TableHead | Tag::TableRow) => {
                                // A last bare bar is a row still on its way.
                                rows.push(Vec::new());
                                unfinished = text[source].trim() == "|";
                            }
                            Event::End(TagEnd::TableCell) => {
                                if let Some(row) = rows.last_mut() {
                                    row.push(std::mem::take(&mut cell));
                                }
                            }
                            Event::End(TagEnd::Table) => break,
                            _ if is_words(&event) => {
                                if let Event::Text(words) | Event::Code(words) = &event {
                                    cell.words.push_str(words);
                                }
                                cell.inline.push(event);
                            }
                            _ => {}
                        }
                    }
                    if unfinished {
                        rows.pop();
                    }
                    table(self, rows);
                    // The parser can also return a last bare bar as a separate paragraph.
                    if let Some((Event::Start(Tag::Paragraph), source)) = events.peek()
                        && range.end == source.start
                        && text[source.start..].trim() == "|"
                    {
                        for (event, _) in events.by_ref() {
                            if event == Event::End(TagEnd::Paragraph) {
                                break;
                            }
                        }
                    }
                }
                _ => {
                    let heading = matches!(event, Event::Start(Tag::Heading { .. }));
                    if let Event::Start(Tag::Heading { level: heading, .. }) = &event {
                        self.open(SPAN_HEADING, level(*heading));
                    }
                    // Tight items have no paragraph around their words.
                    let first = is_words(&event).then_some(event);
                    let rest = std::iter::from_fn(|| {
                        events
                            .next_if(|(event, _)| is_words(event))
                            .map(|(event, _)| event)
                    });
                    self.inline(first.into_iter().chain(rest));
                    if heading {
                        self.close(SPAN_HEADING);
                    }
                }
            }
            if let Some((line, lead, column, above)) = item {
                self.item(line, lead, column, above);
            }
        }
        next
    }

    fn inline<'a>(&mut self, words: impl IntoIterator<Item = Event<'a>>) {
        // The links and pictures around, and whether each leads anywhere.
        let mut links: Vec<bool> = Vec::new();
        let mut picture = (0, String::new());
        for event in words {
            match event {
                Event::Start(Tag::Emphasis) => self.open(SPAN_ITALIC, 0),
                Event::End(TagEnd::Emphasis) => self.close(SPAN_ITALIC),
                Event::Start(Tag::Strong) => self.open(SPAN_BOLD, 0),
                Event::End(TagEnd::Strong) => self.close(SPAN_BOLD),
                Event::Start(Tag::Strikethrough) => self.open(SPAN_STRIKE, 0),
                Event::End(TagEnd::Strikethrough) => self.close(SPAN_STRIKE),
                Event::Start(Tag::Link { dest_url, .. }) => {
                    let goes = refs::goes(&dest_url, &self.names);
                    links.push(self.begin_link(goes));
                }
                // A picture is its description, or its file's name, and opens.
                Event::Start(Tag::Image { dest_url, .. }) => {
                    let goes = refs::goes(&dest_url, &self.names).filter(|_| links.is_empty());
                    let name = dest_url.rsplit('/').next().unwrap_or(&dest_url);
                    picture = (self.utf16, name.to_owned());
                    links.push(self.begin_link(goes));
                }
                Event::End(end @ (TagEnd::Link | TagEnd::Image)) => {
                    if end == TagEnd::Image && picture.0 == self.utf16 {
                        self.push(&std::mem::take(&mut picture.1));
                    }
                    if links.pop() == Some(true) {
                        self.close(SPAN_PRESS);
                        self.close(SPAN_LINK);
                    }
                }
                Event::Code(text) if links.is_empty() => self.code(&text),
                Event::Code(text) => self.styled(&text, SPAN_CODE, 0),
                Event::Text(text) if links.is_empty() => self.addresses(&text, true),
                Event::Text(text) => self.push(&text),
                Event::Html(text) | Event::InlineHtml(text) => self.push(&text),
                Event::SoftBreak => self.push(" "),
                Event::HardBreak => self.push("\n"),
                Event::TaskListMarker(done) => self.push(if done { "[x] " } else { "[ ] " }),
                _ => {}
            }
        }
    }

    /// Starts a link to where it `goes`; whether it goes anywhere.
    fn begin_link(&mut self, goes: Option<String>) -> bool {
        let Some(goes) = goes else {
            return false;
        };
        let target = self.target(goes);
        self.open(SPAN_LINK, target);
        self.open(SPAN_PRESS, press(ACT_TARGET, target));
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spans_with_args(rendered: &Rendered, kind: i32) -> impl Iterator<Item = (String, i32)> {
        let units: Vec<u16> = rendered.text.encode_utf16().collect();
        rendered
            .spans
            .chunks(4)
            .filter(move |quad| quad[2] == kind)
            .map(move |quad| {
                (
                    String::from_utf16_lossy(&units[quad[0] as usize..quad[1] as usize]),
                    quad[3],
                )
            })
    }

    fn spans_of(rendered: &Rendered, kind: i32) -> Vec<String> {
        spans_with_args(rendered, kind)
            .map(|(line, _)| line)
            .collect()
    }

    #[test]
    fn styles_inline_markdown_by_utf16_offset() {
        // The em dash and the arrow are one UTF-16 unit each but three UTF-8 bytes: offsets must count the former.
        let rendered = markdown("Done — **4 files** → `agent/soft-deletes`");
        assert_eq!(rendered.text, "Done — 4 files → agent/soft-deletes");
        assert_eq!(spans_of(&rendered, SPAN_BOLD), ["4 files"]);
        assert_eq!(spans_of(&rendered, SPAN_CODE), ["agent/soft-deletes"]);
    }

    #[test]
    fn a_tables_cells_read_from_the_right_stay_in_their_columns() {
        // Every line's strong characters in the order they are drawn in: a mark between two cells keeps them apart.
        let rendered = markdown("| שם | עיר |\n| - | - |\n| דנה | 12 |\n");
        assert_eq!(
            rendered.text,
            "שם   \u{200E} עיר\n─────────\nדנה  \u{200E} 12"
        );
        let drawn = |cell| markdown(&format!("| a | {cell} |\n| - | - |\n")).text;
        assert!(drawn("مرحبا").contains('\u{200E}'));
        assert!(!drawn("héllo → 😀 日本").contains('\u{200E}'));
    }

    #[test]
    fn highlights_a_fenced_block_and_aligns_a_table() {
        let rendered = markdown(
            "| file | change |\n| --- | --- |\n| schema.ts | +3 |\n\n```ts\nconst a = 1;\n```\n",
        );
        assert_eq!(
            spans_of(&rendered, SPAN_TABLE),
            ["file        change\n──────────────────\nschema.ts   +3"]
        );
        assert_eq!(spans_of(&rendered, SPAN_BLOCK), ["const a = 1;"]);
        assert_eq!(syntax_of(&rendered, SYNTAX_KEYWORD), ["const"]);
        assert_eq!(syntax_of(&rendered, SYNTAX_NUMBER), ["1"]);
        assert!(
            syntax_of(&rendered, 0).is_empty(),
            "a token with no role carries no span"
        );
    }

    #[test]
    fn colours_code_by_role_as_the_mock_does() {
        let rendered = markdown(
            "```ts\n// open it\nasync function go() {\n  const session = await stripe.sessions.create({ mode: \"sub\", n: 1 });\n}\n```\n",
        );
        // A line comment runs to its newline, as the grammar scopes it.
        assert_eq!(syntax_of(&rendered, SYNTAX_COMMENT), ["// open it\n"]);
        // syntect's bundled JavaScript grammar predates `await`, which it reads as a name.
        assert_eq!(
            syntax_of(&rendered, SYNTAX_KEYWORD),
            ["async", "function", "const"]
        );
        assert_eq!(syntax_of(&rendered, SYNTAX_FUNCTION), ["go", "create"]);
        assert_eq!(syntax_of(&rendered, SYNTAX_STRING), ["\"sub\""]);
        assert_eq!(syntax_of(&rendered, SYNTAX_NUMBER), ["1"]);
        // The rest, the operator `=` included, keeps the text's own ink.
        let coloured: usize = [
            SYNTAX_COMMENT,
            SYNTAX_KEYWORD,
            SYNTAX_FUNCTION,
            SYNTAX_STRING,
            SYNTAX_NUMBER,
        ]
        .iter()
        .map(|role| syntax_of(&rendered, *role).len())
        .sum();
        assert_eq!(coloured, spans_of(&rendered, SPAN_SYNTAX).len());
    }

    fn syntax_of(rendered: &Rendered, role: i32) -> Vec<String> {
        let units: Vec<u16> = rendered.text.encode_utf16().collect();
        rendered
            .spans
            .chunks(4)
            .filter(|quad| quad[2] == SPAN_SYNTAX && quad[3] == role)
            .map(|quad| String::from_utf16_lossy(&units[quad[0] as usize..quad[1] as usize]))
            .collect()
    }

    #[test]
    fn numbers_ordered_lists_and_lets_an_assembler_append_after_them() {
        let mut builder = Builder::default();
        builder.markdown("1. one\n2. two");
        builder.block(true);
        let start = builder.utf16();
        builder.push("◌ Read");
        builder.span(start, builder.utf16(), SPAN_TOOL, 0);
        let rendered = builder.finish();
        assert_eq!(rendered.text, "1.\tone\n2.\ttwo\n◌ Read");
        assert_eq!(spans_of(&rendered, SPAN_TOOL), ["◌ Read"]);
    }

    #[test]
    fn links_a_whole_address_and_nothing_after_it() {
        assert_eq!(
            markdown("see https://x.dev/a_b?c=1&d=2_e, or (http://y.dev).").targets,
            ["https://x.dev/a_b?c=1&d=2_e", "http://y.dev"]
        );
        assert_eq!(
            markdown("http://a.dev/*b* then https://c.dev").targets,
            ["http://a.dev/", "https://c.dev"]
        );
        assert_eq!(
            markdown("[[https://x.dev/]] http://[::1]:80/a").targets,
            ["https://x.dev/", "http://[::1]:80/a"]
        );
        for no_address in ["http:// https://", "http://[your-host]/a", "http://."] {
            let rendered = markdown(no_address);
            assert!(rendered.targets.is_empty(), "{no_address}");
            assert_eq!(rendered.text, no_address);
        }
    }

    #[test]
    fn a_link_to_a_file_opens_it_and_one_that_leads_nowhere_is_words() {
        let goes = |dest: &str| markdown(&format!("[x]({dest})")).targets;
        for (dest, target) in [
            ("docs/report.md", "file:docs/report.md"),
            ("./docs/a%20b.md#L12-L20", "file:docs/a b.md:12"),
            ("/work/src/a.ts:12:3", "file:src/a.ts:12"),
            ("file:///work/a.md", "file:a.md"),
            ("sandbox:/work/a.md", "file:a.md"),
            ("notes.md:12", "file:notes.md:12"),
            ("b/src/a.ts", "file:src/a.ts"),
            ("100%.md", "file:100%.md"),
            ("//x.dev/a", "https://x.dev/a"),
            ("mailto:a@x.dev", "mailto:a@x.dev"),
            (
                "/history/worktrees/1/.intentic/records/artifacts/r/",
                "file:.intentic/records/artifacts/r/",
            ),
        ] {
            assert_eq!(goes(dest), [target], "{dest}");
        }
        for nowhere in ["#part", "/etc/hosts", "~/notes.md"] {
            assert!(goes(nowhere).is_empty(), "{nowhere}");
        }
    }

    #[test]
    fn a_path_in_the_words_is_a_link_said_by_its_files_name() {
        let drawn = |text: &str| {
            let rendered = markdown(text);
            (rendered.text, rendered.targets)
        };
        assert_eq!(
            drawn("Fixed `src/app/main.ts:12`, see docs/guide.md. And lib/x.rs(3,4)?"),
            (
                "Fixed main.ts:12, see guide.md. And x.rs:3?".into(),
                vec![
                    "file:src/app/main.ts:12".into(),
                    "file:docs/guide.md".into(),
                    "file:lib/x.rs:3".into()
                ]
            )
        );
        let code = markdown("run `cat a/b/c.md | head`");
        assert_eq!(code.text, "run cat c.md | head");
        assert_eq!(spans_of(&code, SPAN_CODE), ["cat c.md | head"]);
        assert_eq!(spans_of(&code, SPAN_LINK), ["c.md"]);
        for words in [
            "3/4.5 and/or README.md",
            "https://x.dev/a/b.html",
            "/tmp/x/a.log ~/a/b.md",
            "www.x.dev/a/b.html",
        ] {
            let rendered = markdown(words);
            assert_eq!(rendered.text, words);
            assert!(rendered.targets.iter().all(|to| to.starts_with("http")));
        }
        assert_eq!(
            drawn("[the a/b.md file](https://x.dev)").0,
            "the a/b.md file"
        );
    }

    #[test]
    fn a_name_the_message_is_known_to_mean_links_to_that_file() {
        let mut builder = Builder::default();
        builder.name(vec![NamedArtifact {
            name: "shot.png".into(),
            path: "artifacts/shot.png".into(),
        }]);
        builder.markdown("Took `shot.png`, not `other.png`.");
        let rendered = builder.finish();
        assert_eq!(rendered.text, "Took shot.png, not other.png.");
        assert_eq!(rendered.targets, ["file:artifacts/shot.png"]);
    }

    #[test]
    fn a_picture_is_its_description_and_opens() {
        let rendered = markdown("![The board](shots/board.png) ![](https://x.dev/a.png)");
        assert_eq!(rendered.text, "The board a.png");
        assert_eq!(
            rendered.targets,
            ["file:shots/board.png", "https://x.dev/a.png"]
        );
        let linked = markdown("[![Build](b.svg)](https://ci.dev)");
        assert_eq!((linked.text.as_str(), linked.targets.len()), ("Build", 1));
    }

    #[test]
    fn an_items_words_go_on_its_markers_line() {
        let drawn = |text: &str| markdown(text).text;
        assert_eq!(
            drawn("1. one\n\n2. two\n\n   more"),
            "1.\tone\n2.\ttwo\nmore"
        );
        assert_eq!(drawn("- # Head\n- > said"), "•\tHead\n•\tsaid");
        // Words after a block inside an item start a line of their own.
        assert_eq!(drawn("- a\n  ```\n  b\n  ```\n  c"), "•\ta\nb\nc");
        assert_eq!(drawn("- [x] done\n- [ ] not"), "•\t[x] done\n•\t[ ] not");
    }

    #[test]
    fn html_starts_a_line_of_its_own() {
        assert_eq!(markdown("one\n\n<div>\n\ntwo").text, "one\n\n<div>\n\ntwo");
        assert_eq!(markdown("one <b>two</b>").text, "one <b>two</b>");
    }

    #[test]
    fn a_few_words_never_draw_a_row_many_times_their_size() {
        let deep = format!("{}x", "- ".repeat(4000));
        assert!(markdown(&deep).text.len() < 800_000);
        let wide = format!(
            "|a|b|\n|-|-|\n|{}|b|\n{}",
            "w".repeat(20_000),
            "|a\n".repeat(5000)
        );
        assert!(markdown(&wide).text.len() < 300_000);
    }

    // Each took time by the square of its length: minutes for what a page of links or code takes milliseconds for.
    #[test]
    fn a_long_answer_takes_no_longer_for_each_of_its_parts() {
        let started = std::time::Instant::now();
        let links = "http://x.dev/a ".repeat(100_000);
        assert_eq!(markdown(&links).targets.len(), 100_000);
        let blocks = "```\na\n```\n".repeat(40_000);
        let rendered = markdown(&blocks);
        assert_eq!(spans_of_count(&rendered, SPAN_BLOCK), 40_000);
        assert!(
            started.elapsed() < std::time::Duration::from_secs(20),
            "{:?}",
            started.elapsed()
        );
    }

    fn spans_of_count(rendered: &Rendered, kind: i32) -> usize {
        rendered
            .spans
            .chunks(4)
            .filter(|quad| quad[2] == kind)
            .count()
    }

    #[test]
    fn a_bar_in_a_tables_code_ends_the_cell() {
        assert_eq!(
            markdown("|a|b|\n|-|-|\n|`x | y`|z|\n|\\|| w\n|q").text,
            "a    b\n───────\n`x   y`\n|    w\nq    "
        );
        assert_eq!(
            markdown("|a|b|\n|-|-|\n|1|2|\n|").text,
            "a   b\n─────\n1   2"
        );
    }

    #[test]
    fn an_items_lines_stand_under_its_words() {
        fn hung(text: &str) -> Vec<(String, i32, i32, i32)> {
            let r = markdown(text);
            spans_with_args(&r, SPAN_HANG)
                .map(|(line, arg)| (line, arg & 255, (arg >> 8) & 255, (arg >> 16) & 255))
                .collect()
        }
        assert_eq!(
            hung("- a **b**\n- c\n  - d\n\n    e"),
            [
                ("•\ta b".into(), 0, 16, 0),
                ("•\tc".into(), 0, 16, 4),
                ("◦\td".into(), 16, 16, 4),
                ("e".into(), 32, 0, 4),
            ]
        );
        assert_eq!(
            hung("7. a\\\n   b"),
            [("7.\ta".into(), 0, 22, 0), ("b".into(), 22, 0, 0)]
        );
        assert_eq!(
            hung("- a\n-"),
            [("•\ta".into(), 0, 16, 0), ("•\t".into(), 0, 16, 4)]
        );
    }

    #[test]
    fn a_heading_stands_nearer_what_it_is_over_than_what_it_follows() {
        fn rooms(text: &str) -> Vec<i32> {
            let r = markdown(text);
            spans_with_args(&r, SPAN_SIZE)
                .filter_map(|(line, arg)| (line == "\n").then_some(arg))
                .collect()
        }
        assert_eq!(
            rooms("a\n\nb\n\n## C\n\nd\n\n### E\n\n- f\n- g\n\nh"),
            [
                ROOM,
                ROOM_SECTION,
                ROOM_UNDER,
                ROOM_HEADING,
                ROOM_UNDER,
                ROOM
            ]
        );
        assert_eq!(rooms("a\n\n**B:**\n\n- c"), [ROOM_LEAD, ROOM_UNDER]);
        assert_eq!(rooms("a\n\n**B**:\n\nc"), [ROOM_LEAD, ROOM_UNDER]);
        assert_eq!(
            rooms("a\n\n**B:** c\n\nd **e**\n\n- f"),
            [ROOM, ROOM, ROOM_LIST]
        );
        assert_eq!(rooms("**a** b **c**\n\nd"), [ROOM]);
    }

    #[test]
    fn a_table_of_words_reads_down_the_column_but_values_stay_lined_up() {
        let pairs = markdown(
            "| Your idea | Instead |\n| - | - |\n| Can't be removed | The PC always **keeps** one, and says which it is |\n| Shared | |",
        );
        assert_eq!(
            pairs.text,
            "Your idea → Instead\n\nCan't be removed\nThe PC always keeps one, and says which it is\n\nShared"
        );
        assert_eq!(
            spans_of(&pairs, SPAN_BOLD),
            ["Can't be removed", "keeps", "Shared"]
        );
        assert!(spans_of(&pairs, SPAN_TABLE).is_empty());
        let several = markdown(
            "| | Live | Copy |\n| - | - | - |\n| What | Your code, both ways, as it changes | `state` alone |",
        );
        assert_eq!(
            several.text,
            "What\nLive: Your code, both ways, as it changes\nCopy: state alone"
        );
        assert_eq!(spans_of(&several, SPAN_CODE), ["state"]);
        let numbers = markdown(
            "| aaaaaaaaaa | bbbbbbbbbb | cccccccccc | dddddddddd |\n| - | - | - | - |\n| 1 | 2 | 3 | 4 |",
        );
        assert_eq!(spans_of(&numbers, SPAN_TABLE).len(), 1);
    }
}
