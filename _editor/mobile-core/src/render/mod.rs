//! Text turned into what a text view draws: one string and its styles as flat `[start, end, kind, arg]` quads, offsets
//! in UTF-16 code units (what a Kotlin `String` and a Swift `NSString` index by). Markdown is parsed with
//! pulldown-cmark, fenced code is highlighted with syntect, and tables become aligned monospace text. A row assembler
//! (a transcript row, a board card) appends its own pieces to a [`Builder`] around the markdown it renders.

use pulldown_cmark::{CodeBlockKind, Event, HeadingLevel, Options, Parser, Tag, TagEnd};
use std::sync::OnceLock;
use syntect::easy::HighlightLines;
use syntect::highlighting::{
    Color, ScopeSelectors, StyleModifier, Theme, ThemeItem, ThemeSettings,
};
use syntect::parsing::SyntaxSet;

#[rustfmt::skip]
pub mod catalog;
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
/// The lines it covers start `arg` dp in: what a row's opened material hangs from.
pub const SPAN_INDENT: i32 = 21;
/// A tool's output: monospace on the theme's inset, scrolled sideways rather than wrapped, like a code block.
pub const SPAN_OUTPUT: i32 = 22;
/// A line of a diff; `arg` is 1 added, 2 removed.
pub const SPAN_DIFF: i32 = 23;
/// Text pushed to the far edge of its line, after the tab the row put before it: a tool's "3 matches".
pub const SPAN_END: i32 = 24;
/// A token of highlighted code; `arg` is its role, a `SYNTAX_*`, which the app draws in that look's colour for it.
pub const SPAN_SYNTAX: i32 = 25;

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

    /// `piece` (assembled apart, as a card's body is to measure it first) after what is here, its lines hung `indent` dp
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
        let before = self.utf16;
        while self.text.ends_with('\n') {
            self.text.pop();
            self.utf16 -= 1;
        }
        if self.utf16 < before {
            let end = self.utf16 as i32;
            for quad in self.spans.chunks_mut(4) {
                quad[1] = quad[1].min(end);
            }
            if self.spans.chunks(4).any(|quad| quad[1] <= quad[0]) {
                let mut kept = Vec::with_capacity(self.spans.len());
                for quad in self.spans.chunks(4).filter(|quad| quad[1] > quad[0]) {
                    kept.extend_from_slice(quad);
                }
                self.spans = kept;
            }
        }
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

    /// Starts a block on a line of its own, with a blank line before it unless it is a list item.
    pub fn block(&mut self, tight: bool) {
        if self.text.is_empty() {
            return;
        }
        let wanted = if tight { "\n" } else { "\n\n" };
        while !self.text.ends_with(wanted) {
            if tight && self.text.ends_with('\n') {
                break;
            }
            self.push("\n");
        }
    }
}

impl Builder {
    /// `text`, with each bare web address in it a link, as the web's markdown makes one.
    pub fn linkified(&mut self, text: &str) {
        let mut rest = text;
        while let Some(at) = rest.find("https://").or_else(|| rest.find("http://")) {
            self.push(&rest[..at]);
            let tail = &rest[at..];
            let end = tail
                .find(|c: char| c.is_whitespace() || matches!(c, '<' | '>' | '"' | '`'))
                .unwrap_or(tail.len());
            // Punctuation that ends a sentence ends the address too.
            let address = tail[..end].trim_end_matches(['.', ',', ';', ':', '!', '?', ')', '\'']);
            let target = self.target(address.to_owned());
            let start = self.utf16;
            self.push(address);
            self.span(start, self.utf16, SPAN_LINK, target);
            self.span(start, self.utf16, SPAN_PRESS, press(ACT_TARGET, target));
            rest = &tail[address.len()..];
        }
        self.push(rest);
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

fn code_block(builder: &mut Builder, fence: &str, code: &str) {
    let highlighting = highlighting();
    let syntax = highlighting
        .syntaxes
        .find_syntax_by_token(language(fence))
        .unwrap_or_else(|| highlighting.syntaxes.find_syntax_plain_text());
    let mut lines = HighlightLines::new(syntax, &highlighting.theme);
    let start = builder.utf16;
    for line in syntect::util::LinesWithEndings::from(code) {
        match lines.highlight_line(line, &highlighting.syntaxes) {
            Ok(ranges) => {
                for (style, piece) in ranges {
                    let from = builder.utf16;
                    builder.push(piece);
                    builder.syntax(from, i32::from(style.foreground.r));
                }
            }
            Err(_) => builder.push(line),
        }
    }
    while builder.text.ends_with('\n') {
        builder.text.pop();
        builder.utf16 -= 1;
    }
    // The last line's colour ran over the newline just trimmed: end every span at the block's end.
    let end = builder.utf16 as i32;
    for quad in builder.spans.chunks_mut(4) {
        quad[1] = quad[1].min(end);
    }
    let mut kept = Vec::with_capacity(builder.spans.len());
    for quad in builder.spans.chunks(4).filter(|quad| quad[1] > quad[0]) {
        kept.extend_from_slice(quad);
    }
    builder.spans = kept;
    builder.span(start, builder.utf16, SPAN_BLOCK, 0);
}

fn table(builder: &mut Builder, rows: &[Vec<String>]) {
    let columns = rows.iter().map(Vec::len).max().unwrap_or(0);
    let mut widths = vec![0usize; columns];
    for row in rows {
        for (column, cell) in row.iter().enumerate() {
            widths[column] = widths[column].max(cell.chars().count());
        }
    }
    let start = builder.utf16;
    for (index, row) in rows.iter().enumerate() {
        let line_start = builder.utf16;
        for (column, width) in widths.iter().enumerate() {
            if column > 0 {
                builder.push(" │ ");
            }
            let cell = row.get(column).map_or("", String::as_str);
            builder.push(cell);
            builder.push(&" ".repeat(width - cell.chars().count()));
        }
        if index == 0 {
            builder.span(line_start, builder.utf16, SPAN_BOLD, 0);
            builder.push("\n");
            let rule: Vec<String> = widths.iter().map(|width| "─".repeat(*width)).collect();
            builder.push(&rule.join("─┼─"));
        }
        if index + 1 < rows.len() {
            builder.push("\n");
        }
    }
    builder.span(start, builder.utf16, SPAN_TABLE, 0);
}

/// `text` as one string and its spans.
pub fn markdown(text: &str) -> Rendered {
    let mut builder = Builder::with_capacity(text.len() + 64);
    builder.markdown(text);
    builder.finish()
}

impl Builder {
    /// Appends `text`, parsed as markdown, starting a block of its own if anything came before it.
    pub fn markdown(&mut self, text: &str) {
        let builder = self;
        let mut lists: Vec<Option<u64>> = Vec::new();
        let mut code: Option<(String, String)> = None;
        let mut cells: Option<Vec<Vec<String>>> = None;
        for event in Parser::new_ext(text, Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH) {
            if let Some(rows) = cells.as_mut() {
                match event {
                    Event::Start(Tag::TableHead | Tag::TableRow) => rows.push(Vec::new()),
                    Event::Start(Tag::TableCell) => {
                        if let Some(row) = rows.last_mut() {
                            row.push(String::new());
                        }
                    }
                    Event::Text(text) | Event::Code(text) => {
                        if let Some(cell) = rows.last_mut().and_then(|row| row.last_mut()) {
                            cell.push_str(&text);
                        }
                    }
                    Event::End(TagEnd::Table) => {
                        let rows = cells.take().unwrap_or_default();
                        table(builder, &rows);
                    }
                    _ => {}
                }
                continue;
            }
            if let Some((_, body)) = code.as_mut() {
                match event {
                    Event::Text(text) => body.push_str(&text),
                    Event::End(TagEnd::CodeBlock) => {
                        let (fence, body) = code.take().unwrap_or_default();
                        code_block(builder, &fence, &body);
                    }
                    _ => {}
                }
                continue;
            }
            match event {
                Event::Start(Tag::Paragraph) => builder.block(!lists.is_empty()),
                Event::Start(Tag::Heading { level: heading, .. }) => {
                    builder.block(false);
                    builder.open(SPAN_HEADING, level(heading));
                }
                Event::End(TagEnd::Heading(_)) => builder.close(SPAN_HEADING),
                Event::Start(Tag::BlockQuote(_)) => {
                    builder.block(false);
                    builder.open(SPAN_QUOTE, 0);
                }
                Event::End(TagEnd::BlockQuote(_)) => builder.close(SPAN_QUOTE),
                Event::Start(Tag::CodeBlock(kind)) => {
                    builder.block(!lists.is_empty());
                    let fence = match kind {
                        CodeBlockKind::Fenced(fence) => {
                            fence.split_whitespace().next().unwrap_or("").to_owned()
                        }
                        CodeBlockKind::Indented => String::new(),
                    };
                    code = Some((fence, String::new()));
                }
                Event::Start(Tag::List(first)) => {
                    if lists.is_empty() {
                        builder.block(false);
                    }
                    lists.push(first);
                }
                Event::End(TagEnd::List(_)) => {
                    lists.pop();
                }
                Event::Start(Tag::Item) => {
                    builder.block(true);
                    let depth = lists.len().saturating_sub(1);
                    builder.push(&"    ".repeat(depth));
                    match lists.last_mut() {
                        Some(Some(number)) => {
                            builder.push(&format!("{number}. "));
                            *number += 1;
                        }
                        _ => builder.push("•  "),
                    }
                }
                Event::Start(Tag::Table(_)) => {
                    builder.block(false);
                    cells = Some(Vec::new());
                }
                Event::Start(Tag::Emphasis) => builder.open(SPAN_ITALIC, 0),
                Event::End(TagEnd::Emphasis) => builder.close(SPAN_ITALIC),
                Event::Start(Tag::Strong) => builder.open(SPAN_BOLD, 0),
                Event::End(TagEnd::Strong) => builder.close(SPAN_BOLD),
                Event::Start(Tag::Strikethrough) => builder.open(SPAN_STRIKE, 0),
                Event::End(TagEnd::Strikethrough) => builder.close(SPAN_STRIKE),
                Event::Start(Tag::Link { dest_url, .. }) => {
                    let target = builder.target(dest_url.into_string());
                    builder.open(SPAN_LINK, target);
                    builder.open(SPAN_PRESS, press(ACT_TARGET, target));
                }
                Event::End(TagEnd::Link) => {
                    builder.close(SPAN_PRESS);
                    builder.close(SPAN_LINK);
                }
                Event::Code(text) => {
                    let start = builder.utf16;
                    builder.push(&text);
                    builder.span(start, builder.utf16, SPAN_CODE, 0);
                }
                Event::Text(text) => {
                    if builder.open.iter().any(|(kind, _, _)| *kind == SPAN_LINK) {
                        builder.push(&text);
                    } else {
                        builder.linkified(&text);
                    }
                }
                Event::Html(text) | Event::InlineHtml(text) => builder.push(&text),
                Event::SoftBreak => builder.push(" "),
                Event::HardBreak => builder.push("\n"),
                Event::Rule => {
                    builder.block(false);
                    builder.push("———");
                }
                _ => {}
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spans_of(rendered: &Rendered, kind: i32) -> Vec<String> {
        let units: Vec<u16> = rendered.text.encode_utf16().collect();
        rendered
            .spans
            .chunks(4)
            .filter(|quad| quad[2] == kind)
            .map(|quad| String::from_utf16_lossy(&units[quad[0] as usize..quad[1] as usize]))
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
    fn highlights_a_fenced_block_and_aligns_a_table() {
        let rendered = markdown(
            "| file | change |\n| --- | --- |\n| schema.ts | +3 |\n\n```ts\nconst a = 1;\n```\n",
        );
        assert_eq!(
            spans_of(&rendered, SPAN_TABLE),
            ["file      │ change\n──────────┼───────\nschema.ts │ +3    "]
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
        assert_eq!(rendered.text, "1. one\n2. two\n◌ Read");
        assert_eq!(spans_of(&rendered, SPAN_TOOL), ["◌ Read"]);
    }
}
