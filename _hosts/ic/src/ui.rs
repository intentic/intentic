use std::collections::BTreeMap;
use std::io::{IsTerminal, Write};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

/* EVERY BYTE THIS BINARY SHOWS A PERSON, IN ONE PLACE — and the reason it can be pretty at all. */

// modes and capabilities

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Mode {
    /// A person is watching: hierarchy, colour, a repainting status line.
    Rich,
    /// Something is parsing: the historical marker stream, unchanged.
    Plain,
}

/// One step of the flow as the reader meets it: the phase id the wire carries, the words a person reads, and
/// roughly how long it takes. Weights are seconds and they are guesses — they exist so the estimate is about
/// TIME left rather than STEPS left, since "8 of 9" on the near side of a four-minute pull is a lie a step
/// counter tells. They are only ever compared, never shown.
#[derive(Clone, Copy)]
pub struct PlanStep {
    pub phase: &'static str,
    pub label: &'static str,
    pub weight: u32,
}

struct Glyphs {
    ok: &'static str,
    fail: &'static str,
    warn: &'static str,
    skip: &'static str,
    ask: &'static str,
    spinner: &'static [&'static str],
}

const UNICODE: Glyphs = Glyphs {
    ok: "✓",
    fail: "✗",
    warn: "!",
    skip: "·",
    ask: "?",
    spinner: &["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"],
};

const ASCII: Glyphs = Glyphs {
    ok: "+",
    fail: "x",
    warn: "!",
    skip: "-",
    ask: "?",
    spinner: &["|", "/", "-", "\\"],
};

const DIM: &str = "\x1b[2m";
const BOLD: &str = "\x1b[1m";
const GREEN: &str = "\x1b[32m";
const RED: &str = "\x1b[31m";
const YELLOW: &str = "\x1b[33m";
const CYAN: &str = "\x1b[36m";
const RESET: &str = "\x1b[0m";

// layout

/* THE DESIGN SYSTEM'S SHAPES AS PURE FUNCTIONS — text in, lines out, no clock and no stream. The stateful calls below
draw through these, and so does intentic-machine through their twin in _devices/local-agent/src/layout.ts; both are
held to _shared/sandbox-run/src/terminal-layout.fixture.json, so a person sees one layout whichever binary is talking.
Which shape a command draws is docs/ops/cli-output-protocol.md. */

/// What every shape needs to know about the screen it is drawn on.
pub(crate) struct Pen {
    color: bool,
    glyphs: &'static Glyphs,
    width: usize,
}

impl Pen {
    fn paint(&self, text: &str, color: &str) -> String {
        if self.color && !text.is_empty() {
            format!("{color}{text}{RESET}")
        } else {
            text.to_string()
        }
    }

    fn glyph(&self, tone: Tone) -> String {
        match tone {
            Tone::Ok => self.paint(self.glyphs.ok, GREEN),
            Tone::Fail => self.paint(self.glyphs.fail, RED),
            Tone::Warn => self.paint(self.glyphs.warn, YELLOW),
            Tone::Skip => self.paint(self.glyphs.skip, DIM),
        }
    }

    /// Spaces that push something `right` wide to the line's last usable column (width - 1, so nothing wraps);
    /// none when there is nothing on the right, so no line ends in padding.
    fn gap(&self, left: usize, right: usize) -> String {
        if right == 0 {
            return String::new();
        }
        " ".repeat(self.width.saturating_sub(1 + left + right).max(1))
    }
}

/// The verdict a glyph carries.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Tone {
    Ok,
    Fail,
    Warn,
    Skip,
}

impl Tone {
    /// The column word a plain log has always used; only the failure shouts.
    fn plain_word(self) -> &'static str {
        match self {
            Tone::Ok => "ok  ",
            Tone::Fail => "FAIL",
            Tone::Warn => "warn",
            Tone::Skip => "skip",
        }
    }
}

/// One row of a report: a verdict, the thing, and a dim half-sentence about it (empty for none).
pub struct Item {
    pub tone: Tone,
    pub name: String,
    pub meta: String,
}

impl Item {
    pub fn new(tone: Tone, name: impl Into<String>, meta: impl Into<String>) -> Item {
        Item {
            tone,
            name: name.into(),
            meta: meta.into(),
        }
    }
}

/// The sentence a declined question settles on, everywhere.
pub const CANCELLED: &str = "Cancelled. Nothing changed.";

/* HOW MANY TERMINAL CELLS A STRING TAKES, which is what every column here is counted in: a CJK ideograph or an emoji
takes two, a combining mark or a zero-width joiner none, a colour escape none. Characters would undercount the first and
overcount the second, and a line counted short is a line the terminal wraps. The tables are a compact cut of Unicode 15.1
(East Asian Wide/Fullwidth; nonspacing, enclosing and format marks in the scripts a name or a message is likely to carry),
identical to layout.ts's and held there by the fixture's `widths` case. */
#[rustfmt::skip]
const WIDE: &[(u32, u32)] = &[
    (0x1100, 0x115f), (0x231a, 0x231b), (0x2329, 0x232a), (0x23e9, 0x23ec), (0x23f0, 0x23f0), (0x23f3, 0x23f3),
    (0x25fd, 0x25fe), (0x2614, 0x2615), (0x2648, 0x2653), (0x267f, 0x267f), (0x2693, 0x2693), (0x26a1, 0x26a1),
    (0x26aa, 0x26ab), (0x26bd, 0x26be), (0x26c4, 0x26c5), (0x26ce, 0x26ce), (0x26d4, 0x26d4), (0x26ea, 0x26ea),
    (0x26f2, 0x26f3), (0x26f5, 0x26f5), (0x26fa, 0x26fa), (0x26fd, 0x26fd), (0x2705, 0x2705), (0x270a, 0x270b),
    (0x2728, 0x2728), (0x274c, 0x274c), (0x274e, 0x274e), (0x2753, 0x2755), (0x2757, 0x2757), (0x2795, 0x2797),
    (0x27b0, 0x27b0), (0x27bf, 0x27bf), (0x2b1b, 0x2b1c), (0x2b50, 0x2b50), (0x2b55, 0x2b55), (0x2e80, 0x3029),
    (0x302e, 0x303e), (0x3041, 0x3096), (0x309b, 0x3247), (0x3250, 0x4dbf), (0x4e00, 0xa4c6), (0xa960, 0xa97c),
    (0xac00, 0xd7a3), (0xf900, 0xfaff), (0xfe10, 0xfe19), (0xfe30, 0xfe6b), (0xff01, 0xff60), (0xffe0, 0xffe6),
    (0x16fe0, 0x16fe3), (0x16ff0, 0x1b2fb), (0x1f004, 0x1f004), (0x1f0cf, 0x1f0cf), (0x1f18e, 0x1f18e),
    (0x1f191, 0x1f19a), (0x1f200, 0x1f320), (0x1f32d, 0x1f335), (0x1f337, 0x1f37c), (0x1f37e, 0x1f393),
    (0x1f3a0, 0x1f3ca), (0x1f3cf, 0x1f3d3), (0x1f3e0, 0x1f3f0), (0x1f3f4, 0x1f3f4), (0x1f3f8, 0x1f43e),
    (0x1f440, 0x1f440), (0x1f442, 0x1f4fc), (0x1f4ff, 0x1f53d), (0x1f54b, 0x1f54e), (0x1f550, 0x1f567),
    (0x1f57a, 0x1f57a), (0x1f595, 0x1f596), (0x1f5a4, 0x1f5a4), (0x1f5fb, 0x1f64f), (0x1f680, 0x1f6c5),
    (0x1f6cc, 0x1f6cc), (0x1f6d0, 0x1f6d2), (0x1f6d5, 0x1f6df), (0x1f6eb, 0x1f6ec), (0x1f6f4, 0x1f6fc),
    (0x1f7e0, 0x1f7f0), (0x1f90c, 0x1f93a), (0x1f93c, 0x1f945), (0x1f947, 0x1f9ff), (0x1fa70, 0x1faf8),
    (0x20000, 0x3fffd),
];
#[rustfmt::skip]
const ZERO: &[(u32, u32)] = &[
    (0x0300, 0x036f), (0x0483, 0x0489), (0x0591, 0x05bd), (0x05bf, 0x05bf), (0x05c1, 0x05c2), (0x05c4, 0x05c5),
    (0x05c7, 0x05c7), (0x0610, 0x061a), (0x061c, 0x061c), (0x064b, 0x065f), (0x0670, 0x0670), (0x06d6, 0x06dc),
    (0x06df, 0x06e4), (0x06e7, 0x06e8), (0x06ea, 0x06ed), (0x0711, 0x0711), (0x0730, 0x074a), (0x07a6, 0x07b0),
    (0x07eb, 0x07f3), (0x07fd, 0x07fd), (0x0816, 0x0819), (0x081b, 0x0823), (0x0825, 0x0827), (0x0829, 0x082d),
    (0x0859, 0x085b), (0x0890, 0x089f), (0x08ca, 0x08e1), (0x08e3, 0x08ff), (0x0e31, 0x0e31), (0x0e34, 0x0e3a),
    (0x0e47, 0x0e4e), (0x1160, 0x11ff), (0x1ab0, 0x1ace), (0x1dc0, 0x1dff), (0x200b, 0x200f), (0x202a, 0x202e),
    (0x2060, 0x206f), (0x20d0, 0x20f0), (0x302a, 0x302d), (0x3099, 0x309a), (0xfe00, 0xfe0f), (0xfe20, 0xfe2f),
    (0xfeff, 0xfeff), (0xe0001, 0xe01ef),
];

fn in_table(table: &[(u32, u32)], point: u32) -> bool {
    table
        .binary_search_by(|&(low, high)| {
            if high < point {
                std::cmp::Ordering::Less
            } else if low > point {
                std::cmp::Ordering::Greater
            } else {
                std::cmp::Ordering::Equal
            }
        })
        .is_ok()
}

/// Cells one character takes: 0 for a control character or a zero-width mark, 2 for a wide one, 1 otherwise.
fn char_width(c: char) -> usize {
    let point = c as u32;
    if c.is_control() {
        0
    } else if point < 0x300 {
        1
    } else if in_table(ZERO, point) {
        0
    } else if in_table(WIDE, point) {
        2
    } else {
        1
    }
}

/// The byte length of the CSI escape (colour, cursor) `text` starts with, if it starts with one: drawn as nothing, and
/// never cut in half. ESC `[`, parameters 0x30-0x3F, intermediates 0x20-0x2F, one final 0x40-0x7E: layout.ts's ESCAPE.
fn escape_at(text: &str) -> Option<usize> {
    let bytes = text.as_bytes();
    if bytes.len() < 3 || bytes[0] != 0x1b || bytes[1] != b'[' {
        return None;
    }
    let mut at = 2;
    while at < bytes.len() && (0x30..=0x3f).contains(&bytes[at]) {
        at += 1;
    }
    while at < bytes.len() && (0x20..=0x2f).contains(&bytes[at]) {
        at += 1;
    }
    (at < bytes.len() && (0x40..=0x7e).contains(&bytes[at])).then_some(at + 1)
}

/// `text` as escapes and characters, in order: `Err` an escape, `Ok` a character.
fn pieces(text: &str) -> impl Iterator<Item = Result<char, &str>> {
    let mut rest = text;
    std::iter::from_fn(move || {
        if let Some(length) = escape_at(rest) {
            let (escape, after) = rest.split_at(length);
            rest = after;
            return Some(Err(escape));
        }
        let first = rest.chars().next()?;
        rest = &rest[first.len_utf8()..];
        Some(Ok(first))
    })
}

/// Cells `text` takes on a terminal, escapes included as nothing.
fn display_width(text: &str) -> usize {
    pieces(text).map(|piece| piece.map_or(0, char_width)).sum()
}

/// `text` followed by spaces up to `column` cells.
fn pad_to(text: &str, column: usize) -> String {
    format!(
        "{text}{}",
        " ".repeat(column.saturating_sub(display_width(text)))
    )
}

/// Text as one line: every control character (a newline, a tab, a carriage return) becomes a space; an escape stays.
fn clean(text: &str) -> String {
    pieces(text)
        .map(|piece| match piece {
            Ok(c) if c.is_control() => " ".to_string(),
            Ok(c) => c.to_string(),
            Err(escape) => escape.to_string(),
        })
        .collect()
}

/// The header of a flow or a report: the title, a dim version stamp on the right, and one dim scope line.
fn heading_lines(pen: &Pen, title: &str, stamp: &str, scope: &str) -> Vec<String> {
    let head = if stamp.is_empty() {
        format!("  {}", pen.paint(title, BOLD))
    } else {
        format!(
            "  {}{}{}",
            pen.paint(title, BOLD),
            pen.gap(2 + display_width(title), display_width(stamp)),
            pen.paint(stamp, DIM)
        )
    };
    let mut lines = vec![String::new(), head];
    if !scope.is_empty() {
        for part in wrap(scope, pen.width.saturating_sub(3)) {
            lines.push(format!("  {}", pen.paint(&part, DIM)));
        }
    }
    lines.push(String::new());
    lines
}

/// The scope line a flow promises when it has nothing more specific to say.
pub fn plan_summary(steps: usize, seconds: u32) -> String {
    let minutes = ((seconds as f32 / 60.0).round() as u32).max(1);
    format!(
        "{steps} step{}, roughly {minutes} minute{}.",
        if steps == 1 { "" } else { "s" },
        if minutes == 1 { "" } else { "s" }
    )
}

/// A step or an action that has finished, with how long it took on the right. `ordinal` is set for a flow's
/// numbered steps.
fn settled_line(pen: &Pen, tone: Tone, ordinal: Option<usize>, label: &str, took: &str) -> String {
    let (number, shown) = match ordinal {
        Some(ordinal) => (
            format!("{ordinal:>2}  "),
            format!("{}  ", pen.paint(&format!("{ordinal:>2}"), DIM)),
        ),
        None => (String::new(), String::new()),
    };
    let left = 5 + display_width(&number) + display_width(label);
    format!(
        "  {}  {shown}{label}{}{}",
        pen.glyph(tone),
        pen.gap(left, display_width(took)),
        pen.paint(took, DIM)
    )
}

/// The one repainted line: spinner, the step's ordinal (a flow's) or none (an action's), its label, a dim detail, and
/// the time on the right. It must never reach the last column, or the terminal wraps it and every later carriage
/// return lands a row late; so it is one line (control characters become spaces) cut to `width - 1` cells, the detail
/// first and then the label, and the time is dropped when not even that fits. layout.ts's liveLine draws the same.
fn live_line(
    pen: &Pen,
    spinner: &str,
    ordinal: Option<usize>,
    label: &str,
    detail: &str,
    took: &str,
) -> String {
    let number = ordinal
        .map(|ordinal| format!("{ordinal:>2}  "))
        .unwrap_or_default();
    let budget = pen.width.saturating_sub(1);
    let lead = 4 + display_width(spinner) + display_width(&number);
    let time = clean(took);
    let right = if lead + display_width(&time) + 1 > budget {
        String::new()
    } else {
        time
    };
    let reserved = if right.is_empty() {
        0
    } else {
        display_width(&right) + 1
    };
    let room = budget.saturating_sub(lead + reserved);
    let shown_label = truncate(&clean(label), room);
    let middle = if detail.is_empty() {
        String::new()
    } else {
        truncate(
            &format!("  ·  {}", clean(detail)),
            room.saturating_sub(display_width(&shown_label)),
        )
    };
    let shown_number = ordinal
        .map(|ordinal| format!("{}  ", pen.paint(&format!("{ordinal:>2}"), DIM)))
        .unwrap_or_default();
    let head = format!(
        "  {}  {shown_number}{shown_label}{}",
        pen.paint(spinner, CYAN),
        pen.paint(&middle, DIM)
    );
    if right.is_empty() {
        return head;
    }
    let pad = room.saturating_sub(display_width(&shown_label) + display_width(&middle));
    format!("{head}{} {}", " ".repeat(pad), pen.paint(&right, DIM))
}

/// The end of a flow: one bold verdict and the run's whole duration.
fn verdict_lines(pen: &Pen, tone: Tone, verdict: &str, took: &str) -> Vec<String> {
    vec![
        String::new(),
        format!(
            "  {}  {}{}{}",
            pen.glyph(tone),
            pen.paint(verdict, BOLD),
            pen.gap(5 + display_width(verdict), display_width(took)),
            pen.paint(took, DIM)
        ),
    ]
}

/// The commands a reader will want later: labels dim and aligned, the command itself in body colour so it reads
/// as copyable — and never truncated, because a clipped command is one that cannot be pasted.
fn footnote_lines(pen: &Pen, footnotes: &[(String, String)]) -> Vec<String> {
    let column = footnotes
        .iter()
        .map(|(what, _)| display_width(what))
        .max()
        .unwrap_or(0);
    footnotes
        .iter()
        .enumerate()
        .map(|(index, (what, command))| {
            let heading = if index == 0 { "later" } else { "" };
            let label = format!("{heading:<6} {}", pad_to(what, column));
            format!("     {}   {command}", pen.paint(&label, DIM))
        })
        .collect()
}

/// A verdict under the running step (a check, a requirement); dim, indented under the step.
fn row_lines(pen: &Pen, tone: Tone, name: &str, note: &str) -> Vec<String> {
    let body = if note.is_empty() {
        name.to_string()
    } else {
        format!("{name} — {note}")
    };
    wrap(&body, pen.width.saturating_sub(10))
        .iter()
        .enumerate()
        .map(|(index, part)| {
            if index == 0 {
                format!("        {} {}", pen.glyph(tone), pen.paint(part, DIM))
            } else {
                format!("          {}", pen.paint(part, DIM))
            }
        })
        .collect()
}

/// The same verdict for a log: the aligned word column ic has always written, byte for byte.
fn plain_row_line(tone: Tone, name: &str, note: &str) -> String {
    if note.is_empty() {
        format!("  {}  {name}", tone.plain_word())
    } else {
        format!("  {}  {name} — {note}", tone.plain_word())
    }
}

/// A report's rows: glyph, name in one aligned column, and a dim note.
fn item_lines(pen: &Pen, items: &[Item]) -> Vec<String> {
    let column = items
        .iter()
        .map(|item| display_width(&item.name))
        .max()
        .unwrap_or(0);
    items
        .iter()
        .map(|item| {
            if item.meta.is_empty() {
                format!("  {}  {}", pen.glyph(item.tone), item.name)
            } else {
                format!(
                    "  {}  {}   {}",
                    pen.glyph(item.tone),
                    pad_to(&item.name, column),
                    pen.paint(&item.meta, DIM)
                )
            }
        })
        .collect()
}

fn plain_item_lines(items: &[Item]) -> Vec<String> {
    items
        .iter()
        .map(|item| plain_row_line(item.tone, &item.name, &item.meta))
        .collect()
}

/// A report's sub-heading.
fn section_lines(pen: &Pen, title: &str) -> Vec<String> {
    vec![String::new(), format!("     {}", pen.paint(title, DIM))]
}

fn plain_section_lines(title: &str) -> Vec<String> {
    vec![String::new(), format!("{title}:")]
}

/// Facts as key and value, keys dim in one column.
fn field_lines(pen: &Pen, fields: &[(String, String)]) -> Vec<String> {
    let column = fields
        .iter()
        .map(|(key, _)| display_width(key))
        .max()
        .unwrap_or(0);
    fields
        .iter()
        .map(|(key, value)| format!("     {}   {value}", pen.paint(&pad_to(key, column), DIM)))
        .collect()
}

fn plain_field_lines(fields: &[(String, String)]) -> Vec<String> {
    fields
        .iter()
        .map(|(key, value)| format!("{key}: {value}"))
        .collect()
}

/// A neutral one-line outcome: an empty report, a cancelled question.
fn quiet_line(pen: &Pen, sentence: &str) -> String {
    format!("  {}  {}", pen.glyph(Tone::Skip), pen.paint(sentence, DIM))
}

/// A question: the question in bold, then what answering yes does, before the reader is asked.
fn question_lines(pen: &Pen, question: &str, consequence: &str) -> Vec<String> {
    let mut lines = vec![format!(
        "  {}  {}",
        pen.paint(pen.glyphs.ask, CYAN),
        pen.paint(question, BOLD)
    )];
    if !consequence.is_empty() {
        for paragraph in consequence.lines() {
            for part in wrap(paragraph, pen.width.saturating_sub(6)) {
                lines.push(format!("     {}", pen.paint(&part, DIM)));
            }
        }
    }
    lines
}

/// A message for a stop: what did not happen, why, and the one thing to do. [`error`] lays it out, and a plain
/// log keeps the headline on the `error:` line its readers take the reason from.
pub fn explain(headline: &str, problem: Option<&str>, fix: Option<&str>) -> String {
    let mut message = headline.to_string();
    if let Some(problem) = problem {
        message.push_str(&format!("\n   problem: {problem}"));
    }
    if let Some(fix) = fix {
        message.push_str(&format!("\n   fix:     {fix}"));
    }
    message
}

/// The stop block: a red headline, then any `problem:`/`fix:` pairs with their labels dim and their values in one
/// column. The words are the caller's — `checks::failure_summary` composes a numbered block that is already the
/// right information — so this only supplies the frame.
fn stop_lines(pen: &Pen, message: &str) -> Vec<String> {
    let mut lines = vec![String::new()];
    let mut rest = message.lines();
    let first = rest.next().unwrap_or_default();
    for (index, part) in wrap(first, pen.width.saturating_sub(6)).iter().enumerate() {
        let painted = pen.paint(part, RED);
        if index == 0 {
            lines.push(format!("  {}  {painted}", pen.glyph(Tone::Fail)));
        } else {
            lines.push(format!("     {painted}"));
        }
    }
    for raw in rest {
        let trimmed = raw.trim_end();
        if trimmed.is_empty() {
            lines.push(String::new());
            continue;
        }
        let indent = trimmed.len() - trimmed.trim_start().len();
        let body = trimmed.trim_start();
        match body
            .split_once(": ")
            .filter(|(label, _)| matches!(label.trim_end(), "problem" | "fix") && indent > 0)
        {
            Some((label, value)) => {
                // "problem:" is the wider label; padding to it puts both values in one column, however long the
                // remedy — and the remedy is the only line on this screen the reader is going to act on.
                let padded = format!("{:<9}", format!("{}:", label.trim_end()));
                let column = indent + 2 + padded.len();
                for (index, part) in wrap(value, pen.width.saturating_sub(column + 1))
                    .iter()
                    .enumerate()
                {
                    if index == 0 {
                        lines.push(format!(
                            "  {:indent$}{}{part}",
                            "",
                            pen.paint(&padded, DIM),
                            indent = indent
                        ));
                    } else {
                        lines.push(format!("{:column$}{part}", "", column = column));
                    }
                }
            }
            None => {
                for (index, part) in wrap(body, pen.width.saturating_sub(indent + 4))
                    .iter()
                    .enumerate()
                {
                    let hang = if index == 0 { indent } else { indent + 3 };
                    lines.push(format!("  {:hang$}{part}", "", hang = hang));
                }
            }
        }
    }
    lines.push(String::new());
    lines
}

/// A numbered list to pick from.
fn pick_lines(pen: &Pen, items: &[(String, String)]) -> Vec<String> {
    let column = items
        .iter()
        .map(|(name, _)| display_width(name))
        .max()
        .unwrap_or(0);
    items
        .iter()
        .enumerate()
        .map(|(index, (name, meta))| {
            let number = pen.paint(&format!("{:>2}", index + 1), CYAN);
            if meta.is_empty() {
                format!("  {number}  {name}")
            } else {
                format!(
                    "  {number}  {}   {}",
                    pad_to(name, column),
                    pen.paint(meta, DIM)
                )
            }
        })
        .collect()
}

// state

struct State {
    mode: Mode,
    color: bool,
    glyphs: &'static Glyphs,
    width: usize,
    plan: Vec<PlanStep>,
    /// Index into `plan` of the running step, when it is one the plan carries.
    index: Option<usize>,
    /// Ordinal of the running step for display — counts every step, planned or not.
    ordinal: usize,
    /// Whether the live line is a flow's numbered step or an action's single line.
    numbered: bool,
    label: String,
    detail: String,
    started: Instant,
    step_started: Instant,
    frame: usize,
    /// A live line is currently on screen and owes an erase before anything else prints.
    live: bool,
    suspended: bool,
    /// Weight of every step already finished, in the plan's own units.
    behind: u32,
    /// Layer id → how far through it docker has reported, for the pull's real fraction.
    layers: BTreeMap<String, f32>,
    /// The pull's readout, never allowed to fall — see `pull_line`.
    pull_percent: u32,
    spinning: bool,
}

static UI: OnceLock<Mutex<State>> = OnceLock::new();

/* STDOUT RESERVED FOR MACHINE OUTPUT. A `--json` run (`ic sandbox fix --json`, which the machine agent parses line by
line) prints its JSON on stdout and every human line on stderr instead: the crate's `println!` (main.rs) and this
renderer both ask here. Set before anything prints, and never unset. */
static HUMAN_ON_STDERR: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Whether human output goes to stderr for this run.
pub fn human_on_stderr() -> bool {
    HUMAN_ON_STDERR.load(std::sync::atomic::Ordering::Relaxed)
}

/// Send every human line of this run to stderr, drawn plain: nothing repaints a stream a program is reading.
pub fn send_human_to_stderr() {
    HUMAN_ON_STDERR.store(true, std::sync::atomic::Ordering::Relaxed);
}

fn ui() -> MutexGuard<'static, State> {
    let cell = UI.get_or_init(|| Mutex::new(State::detect()));
    // A panic while the lock was held must not take every later message with it — the flows here report
    // failures as prose, and a poisoned renderer would replace that with a second, worse panic.
    cell.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl State {
    fn detect() -> State {
        let terminal = std::io::stdout().is_terminal();
        // The protocol's override, honoured by both renderers (docs/ops/cli-output-protocol.md). `nested` is a
        // CHILD's mode — this binary is the one that sets it on the agents it spawns, never the one that runs
        // inside somebody else's checklist — so it is not a value this reads.
        let mode = match std::env::var("INTENTIC_UI").as_deref() {
            _ if human_on_stderr() => Mode::Plain,
            Ok("plain") => Mode::Plain,
            Ok("rich") => Mode::Rich,
            _ if std::env::var("INTENTIC_PLAIN").as_deref() == Ok("1") => Mode::Plain,
            _ if terminal => Mode::Rich,
            _ => Mode::Plain,
        };
        // Windows consoles need virtual-terminal processing switched on before any escape means anything, and
        // a console old enough to refuse is also one we should not send box-drawing to.
        let vt = enable_vt();
        let color = mode == Mode::Rich
            && vt
            && (std::env::var_os("FORCE_COLOR").is_some()
                || std::env::var_os("NO_COLOR").is_none());
        State {
            mode,
            color,
            glyphs: if vt && unicode_safe() {
                &UNICODE
            } else {
                &ASCII
            },
            width: terminal_width(),
            plan: Vec::new(),
            index: None,
            ordinal: 0,
            numbered: true,
            label: String::new(),
            detail: String::new(),
            started: Instant::now(),
            step_started: Instant::now(),
            frame: 0,
            live: false,
            suspended: false,
            behind: 0,
            layers: BTreeMap::new(),
            pull_percent: 0,
            spinning: false,
        }
    }

    fn paint(&self, text: &str, color: &str) -> String {
        if self.color {
            format!("{color}{text}{RESET}")
        } else {
            text.to_string()
        }
    }

    fn pen(&self) -> Pen {
        Pen {
            color: self.color,
            glyphs: self.glyphs,
            width: self.width,
        }
    }
}

/// The version stamp a header carries on its right; none for a checkout build, whose version means nothing.
fn stamp() -> String {
    let version = crate::VERSION;
    if version == "0.0.0" {
        String::new()
    } else {
        format!("ic {version}")
    }
}

/// Write whole lines to stdout in one lock.
fn emit(lines: &[String]) {
    let mut out = crate::answer::stdout();
    for line in lines {
        let _ = writeln!(out, "{line}");
    }
    let _ = out.flush();
}

/// The narrowest line laid out: below it a budget would reach zero. The same floor and ceiling as ui.ts's widthFrom.
const MIN_WIDTH: usize = 20;
/// Past this a line is too long to read in one sweep, whatever the terminal could hold.
const MAX_WIDTH: usize = 120;

/// Terminal width, without a crate for it and without spawning anything: what the terminal itself reports, else
/// `COLUMNS`, else 80. The terminal is asked because an interactive shell keeps `COLUMNS` to itself rather than
/// exporting it, and being wrong high wraps the one line we repaint and corrupts it.
fn terminal_width() -> usize {
    width_from(reported_width(), std::env::var("COLUMNS").ok().as_deref())
}

/// The rule apart from the probes, so a test can hold it: a reported width wins, then `COLUMNS`, then 80, held between
/// MIN_WIDTH and MAX_WIDTH, and never inflated, so a real 30-column terminal is drawn 30 wide. ui.ts's widthFrom.
fn width_from(reported: Option<usize>, columns: Option<&str>) -> usize {
    let named = columns
        .map(str::trim)
        .filter(|value| !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit()))
        .and_then(|value| value.parse::<usize>().ok())
        .filter(|columns| *columns > 0);
    reported
        .filter(|columns| *columns > 0)
        .or(named)
        .unwrap_or(80)
        .clamp(MIN_WIDTH, MAX_WIDTH)
}

/// The width the terminal reports for stdout, else stderr, else the controlling terminal: the first is a pipe when a
/// caller captures the output, and a live line is only drawn where one of them is a terminal.
#[cfg(any(
    target_os = "linux",
    target_os = "android",
    target_os = "macos",
    target_os = "ios",
    target_os = "freebsd",
    target_os = "openbsd",
    target_os = "netbsd",
    target_os = "dragonfly"
))]
fn reported_width() -> Option<usize> {
    use std::os::fd::AsRawFd;
    // libc is not a dependency of this crate, so the one call is declared here, as enable_vt declares kernel32's.
    #[repr(C)]
    #[derive(Default)]
    struct WindowSize {
        rows: u16,
        columns: u16,
        x_pixels: u16,
        y_pixels: u16,
    }
    #[cfg(any(target_env = "musl", target_os = "android"))]
    type Request = core::ffi::c_int;
    #[cfg(not(any(target_env = "musl", target_os = "android")))]
    type Request = core::ffi::c_ulong;
    #[cfg(all(
        any(target_os = "linux", target_os = "android"),
        not(any(
            target_arch = "mips",
            target_arch = "mips64",
            target_arch = "powerpc",
            target_arch = "powerpc64",
            target_arch = "sparc64"
        ))
    ))]
    const TIOCGWINSZ: Request = 0x5413;
    #[cfg(not(all(
        any(target_os = "linux", target_os = "android"),
        not(any(
            target_arch = "mips",
            target_arch = "mips64",
            target_arch = "powerpc",
            target_arch = "powerpc64",
            target_arch = "sparc64"
        ))
    )))]
    const TIOCGWINSZ: Request = 0x4008_7468;
    extern "C" {
        fn ioctl(fd: core::ffi::c_int, request: Request, ...) -> core::ffi::c_int;
    }
    let ask = |fd: core::ffi::c_int| -> Option<usize> {
        let mut size = WindowSize::default();
        // SAFETY: TIOCGWINSZ writes one winsize, which WindowSize lays out, and nothing else.
        let asked = unsafe { ioctl(fd, TIOCGWINSZ, &mut size as *mut WindowSize) };
        (asked == 0 && size.columns > 0).then_some(usize::from(size.columns))
    };
    ask(1).or_else(|| ask(2)).or_else(|| {
        let tty = std::fs::File::open("/dev/tty").ok()?;
        ask(tty.as_raw_fd())
    })
}

#[cfg(windows)]
fn reported_width() -> Option<usize> {
    use std::os::windows::io::AsRawHandle;
    #[repr(C)]
    #[derive(Default)]
    struct Coord {
        x: i16,
        y: i16,
    }
    #[repr(C)]
    #[derive(Default)]
    struct SmallRect {
        left: i16,
        top: i16,
        right: i16,
        bottom: i16,
    }
    #[repr(C)]
    #[derive(Default)]
    struct ScreenBufferInfo {
        size: Coord,
        cursor: Coord,
        attributes: u16,
        window: SmallRect,
        maximum: Coord,
    }
    const STD_OUTPUT_HANDLE: u32 = -11i32 as u32;
    const STD_ERROR_HANDLE: u32 = -12i32 as u32;
    extern "system" {
        fn GetStdHandle(handle: u32) -> *mut core::ffi::c_void;
        fn GetConsoleScreenBufferInfo(
            console: *mut core::ffi::c_void,
            info: *mut ScreenBufferInfo,
        ) -> i32;
    }
    let ask = |handle: *mut core::ffi::c_void| -> Option<usize> {
        if handle.is_null() || handle as isize == -1 {
            return None;
        }
        let mut info = ScreenBufferInfo::default();
        // SAFETY: the call fills one CONSOLE_SCREEN_BUFFER_INFO, which ScreenBufferInfo lays out, or fails.
        if unsafe { GetConsoleScreenBufferInfo(handle, &mut info) } == 0 {
            return None;
        }
        let columns = i32::from(info.window.right) - i32::from(info.window.left) + 1;
        usize::try_from(columns).ok().filter(|columns| *columns > 0)
    };
    // SAFETY: GetStdHandle only reads the process's standard handles.
    ask(unsafe { GetStdHandle(STD_OUTPUT_HANDLE) })
        .or_else(|| ask(unsafe { GetStdHandle(STD_ERROR_HANDLE) }))
        .or_else(|| {
            let console = std::fs::OpenOptions::new()
                .read(true)
                .write(true)
                .open("CONOUT$")
                .ok()?;
            ask(console.as_raw_handle().cast())
        })
}

#[cfg(not(any(
    windows,
    target_os = "linux",
    target_os = "android",
    target_os = "macos",
    target_os = "ios",
    target_os = "freebsd",
    target_os = "openbsd",
    target_os = "netbsd",
    target_os = "dragonfly"
)))]
fn reported_width() -> Option<usize> {
    None
}

#[cfg(windows)]
fn enable_vt() -> bool {
    // kernel32 is linked into every Windows binary; declaring the three calls here avoids a crate in a
    // binary the setup one-liner downloads on every run.
    const STD_OUTPUT_HANDLE: u32 = -11i32 as u32;
    const ENABLE_VIRTUAL_TERMINAL_PROCESSING: u32 = 0x0004;
    extern "system" {
        fn GetStdHandle(handle: u32) -> *mut core::ffi::c_void;
        fn GetConsoleMode(handle: *mut core::ffi::c_void, mode: *mut u32) -> i32;
        fn SetConsoleMode(handle: *mut core::ffi::c_void, mode: u32) -> i32;
    }
    unsafe {
        let handle = GetStdHandle(STD_OUTPUT_HANDLE);
        if handle.is_null() {
            return false;
        }
        let mut mode: u32 = 0;
        if GetConsoleMode(handle, &mut mode) == 0 {
            return false;
        }
        if mode & ENABLE_VIRTUAL_TERMINAL_PROCESSING != 0 {
            return true;
        }
        SetConsoleMode(handle, mode | ENABLE_VIRTUAL_TERMINAL_PROCESSING) != 0
    }
}

#[cfg(not(windows))]
fn enable_vt() -> bool {
    true
}

/// Whether the glyphs above will render. Unix terminals have been UTF-8 by default for two decades, and a
/// locale is frequently unset under `sudo` and inside `curl … | sh`, so an unset one is not evidence of
/// anything; only an explicitly non-UTF-8 locale is.
#[cfg(not(windows))]
fn unicode_safe() -> bool {
    locale_is_utf8(|name| std::env::var(name).ok())
}

/// The rule apart from the environment, so a test can hold it: the first of LC_ALL, LC_CTYPE and LANG that is set AND
/// not empty names the encoding, as POSIX reads them (an empty LC_ALL defers to LANG); none at all is no evidence.
/// ui.ts's unicodeSafe reads them the same way.
#[cfg_attr(windows, allow(dead_code))]
fn locale_is_utf8(var: impl Fn(&str) -> Option<String>) -> bool {
    match ["LC_ALL", "LC_CTYPE", "LANG"]
        .into_iter()
        .find_map(|name| var(name).filter(|value| !value.is_empty()))
    {
        Some(locale) => {
            let locale = locale.to_ascii_lowercase();
            locale.contains("utf-8") || locale.contains("utf8")
        }
        None => true,
    }
}

#[cfg(windows)]
fn unicode_safe() -> bool {
    // A console that took VT is modern enough for these; one that refused would print mojibake.
    true
}

// the public surface

pub fn mode() -> Mode {
    ui().mode
}

pub fn is_rich() -> bool {
    mode() == Mode::Rich
}

/// The banner, and the shape of what is about to happen. The plan is drawn as a promise about SCOPE and TIME — one
/// dim line — rather than a list: a list here would be read once and then repeated line by line as the run ticks it
/// off, and two renderings of the same nine things is how a screen stops being read at all. `scope` replaces the
/// plan's own size-and-time sentence when the flow has something more specific to promise.
pub fn begin(title: &str, plan: Vec<PlanStep>, scope: Option<&str>) {
    let mut state = ui();
    state.plan = plan;
    state.started = Instant::now();
    if state.mode == Mode::Plain {
        return;
    }
    let seconds: u32 = state.plan.iter().map(|step| step.weight).sum();
    let promise = match scope {
        Some(scope) => scope.to_string(),
        None if !state.plan.is_empty() => plan_summary(state.plan.len(), seconds),
        None => String::new(),
    };
    emit(&heading_lines(&state.pen(), title, &stamp(), &promise));
    drop(state);
    start_spinner();
}

/// The plan of a flow whose header is already on screen (a report the person answered a question under): the steps
/// and their weights, without a second header.
pub fn continue_with(plan: Vec<PlanStep>) {
    let mut state = ui();
    state.plan = plan;
    state.started = Instant::now();
    if state.mode == Mode::Plain {
        return;
    }
    drop(state);
    start_spinner();
}

/// Settle the running step with a verdict other than done — a step that finished with something left (`Warn`), or
/// that could not do its work (`Fail`) — without stopping the flow: the uninstall carries on past a step that left
/// something, and names it at the end. Nothing in a log, where the caller's own markers say it.
pub fn settle_step(tone: Tone) {
    let mut state = ui();
    if state.mode == Mode::Plain {
        return;
    }
    settle(&mut state, tone, None);
}

/// A PHASE OF THE FLOW, ANNOUNCED ONCE — prose for the terminal, and a name for anything watching.
///
/// The phase id is the vocabulary the desktop app's plan and the platform's setup report both use, so it must
/// keep going out on the wire exactly as it always has. It is also the one thing a person reading a terminal
/// should never see: `[waiting-health] waiting for the sandbox daemon to come up…` says the same thing twice,
/// once in a shape that reads like an error code. In `Rich` the id selects the step's own words from the plan
/// and the sentence is dropped; off the plan, the sentence is all there is and it is used.
pub fn step(phase: &str, message: &str) {
    let mut state = ui();
    if state.mode == Mode::Plain {
        println!("intentic: [{phase}] {message}");
        return;
    }
    settle(&mut state, Tone::Ok, None);
    let planned = state
        .plan
        .iter()
        .position(|planned| planned.phase == phase)
        .filter(|found| state.index.is_none_or(|current| *found >= current));
    state.index = planned;
    state.numbered = true;
    state.label = planned
        .map(|at| state.plan[at].label.to_string())
        .unwrap_or_else(|| capitalize(message));
    state.detail.clear();
    state.layers.clear();
    state.pull_percent = 0;
    state.ordinal += 1;
    state.step_started = Instant::now();
    state.frame = 0;
    repaint(&mut state);
}

/// Replace the running step's sub-detail — the pull's layer count, a boot step's name. Rich only: in Plain
/// this is narration nobody asked for, and the marker stream is a contract.
pub fn detail(text: &str) {
    let mut state = ui();
    if state.mode == Mode::Plain {
        return;
    }
    if state.detail == text {
        return;
    }
    state.detail = text.to_string();
    repaint(&mut state);
}

/// A settled verdict about one thing — the preflight's checks, the doctor's links, a Windows requirement.
/// `note` is the half-sentence that follows a warn/skip/fail; empty for a pass.
pub fn row(outcome: RowOutcome, name: &str, note: &str) {
    let mut state = ui();
    if state.mode == Mode::Plain {
        // Byte-for-byte the historical rows, including the two-space gutter and the column padding. The separator
        // appears only when there is something after it — the Windows checklist has rows with no note at all, and
        // " — " with nothing behind it reads as truncation.
        println!("{}", plain_row_line(outcome.tone(), name, note));
        return;
    }
    for line in row_lines(&state.pen(), outcome.tone(), name, note) {
        above(&mut state, &line);
    }
}

#[derive(Clone, Copy)]
pub enum RowOutcome {
    Pass,
    Warn,
    Fail,
    Skip,
}

impl RowOutcome {
    fn tone(self) -> Tone {
        match self {
            RowOutcome::Pass => Tone::Ok,
            RowOutcome::Warn => Tone::Warn,
            RowOutcome::Fail => Tone::Fail,
            RowOutcome::Skip => Tone::Skip,
        }
    }
}

/// Narration under the running step — the `intentic: …` sentences the flows print as they go. The prefix is
/// part of the Plain contract and is re-added there, so callers pass the sentence alone.
pub fn note(text: &str) {
    let mut state = ui();
    if state.mode == Mode::Plain {
        println!("intentic: {text}");
        return;
    }
    for part in wrap(text, state.width.saturating_sub(8)) {
        let body = state.paint(&format!("        {part}"), DIM);
        above(&mut state, &body);
    }
}

/// Narration that is a caution rather than progress — degraded, not broken. Goes to stderr in Plain, as it
/// always did. Continuation lines align under the first, so a two-sentence caution reads as one thing.
pub fn warn(text: &str) {
    let mut state = ui();
    if state.mode == Mode::Plain {
        for (index, part) in text.lines().enumerate() {
            if index == 0 {
                eprintln!("intentic: {part}");
            } else {
                eprintln!("          {part}");
            }
        }
        return;
    }
    let marker = state.paint(state.glyphs.warn, YELLOW);
    let mut first = true;
    for paragraph in text.lines() {
        for part in wrap(paragraph, state.width.saturating_sub(9)) {
            let body = state.paint(&part, DIM);
            let rendered = if first {
                format!("     {marker}  {body}")
            } else {
                format!("        {body}")
            };
            first = false;
            above(&mut state, &rendered);
        }
    }
}

/// A CHANGING MEASUREMENT under the running step — megabytes downloaded, seconds left before a wait gives up.
/// Windows-only today: it is the Docker Desktop installer that reports bytes, and the pull reports layers
/// through [`pull_line`] instead.
/// A pipe gets one line per reading, because an install log is a trail and the timings in it are the only
/// record of where a slow install went. A screen gets the newest reading in place, because forty lines of
/// "downloaded 210 MB" is the same information rendered as noise.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn progress(text: &str) {
    let mut state = ui();
    if state.mode == Mode::Plain {
        println!("      {text}");
        return;
    }
    state.detail = text.to_string();
    repaint(&mut state);
}

/// A reading that is only worth seeing while it is current: a clock, a percentage ticking once a second. A screen
/// gets it in place, like [`progress`]; a pipe gets nothing, since a line a second is a log nobody can read — the
/// reader there is the desktop app, which has the same reading as a row's live detail (prepare's `live`).
#[cfg_attr(not(windows), allow(dead_code))]
pub fn live(text: &str) {
    let mut state = ui();
    if state.mode == Mode::Plain {
        return;
    }
    state.detail = text.to_string();
    repaint(&mut state);
}

/// Feed one line of docker's pull output into the live progress. Returns whether the line was ABSORBED — a
/// caller in Rich prints only what this refuses, which is how the pull's forty lines of layer chatter become
/// one readout without also hiding the "unauthorized" that is the whole diagnosis of a failed pull.
pub fn pull_line(text: &str) -> bool {
    if is_pull_noise(text) {
        return true;
    }
    let Some((layer, done)) = parse_layer(text) else {
        return false;
    };
    let mut state = ui();
    state.layers.insert(layer, done);
    state.pull_percent = pull_percent(&state.layers, state.pull_percent);
    state.detail = format!("{} layers · {}%", state.layers.len(), state.pull_percent);
    repaint(&mut state);
    true
}

/// Hand the terminal to a subprocess that writes its own output (docker build, get.docker.com, the piped
/// agent installers). The live line is erased first, and the spinner stops repainting over what follows.
pub fn suspend() {
    let mut state = ui();
    if state.mode == Mode::Plain {
        return;
    }
    erase(&mut state);
    state.suspended = true;
}

pub fn resume() {
    let mut state = ui();
    if state.mode == Mode::Plain {
        return;
    }
    state.suspended = false;
    repaint(&mut state);
}

/// The end of a successful flow, RICH ONLY — callers keep their historical prose for `Plain`, because that ending is
/// seven specific sentences that something downstream may be reading and no abstraction over them would be
/// byte-identical by construction.
///
/// The shape is the argument: a verdict, the one address that matters, the one instruction the reader has to act on,
/// and only then the commands they will want in a week — aligned, and visibly a footnote. The old ending gave all
/// seven the same weight, which put "go back to your browser" third.
pub fn finished(
    verdict: &str,
    address: Option<&str>,
    instruction: &str,
    footnotes: &[(String, String)],
) {
    let mut state = ui();
    if state.mode == Mode::Plain {
        return;
    }
    settle(&mut state, Tone::Ok, None);
    state.spinning = false;
    let pen = state.pen();
    let took = format!("took {}", human_duration(state.started.elapsed()));
    let mut lines = verdict_lines(&pen, Tone::Ok, verdict, &took);
    if let Some(address) = address {
        lines.push(String::new());
        lines.push(format!("     {}", pen.paint(address, CYAN)));
    }
    if !instruction.is_empty() {
        lines.push(String::new());
        lines.extend(
            wrap(instruction, pen.width.saturating_sub(6))
                .iter()
                .map(|part| format!("     {part}")),
        );
    }
    if !footnotes.is_empty() {
        lines.push(String::new());
        lines.extend(footnote_lines(&pen, footnotes));
    }
    lines.push(String::new());
    emit(&lines);
}

/// A stopped run. The running step settles as failed — so the reader sees WHERE it stopped, which an erased line
/// hid — and then the stop block goes to stderr. Compose `message` with [`explain`].
pub fn error(message: &str) {
    let mut state = ui();
    if state.mode == Mode::Plain {
        eprintln!("error: {message}");
        return;
    }
    settle(&mut state, Tone::Fail, None);
    state.spinning = false;
    let mut out = crate::answer::stderr();
    for line in stop_lines(&state.pen(), message) {
        let _ = writeln!(out, "{line}");
    }
    let _ = out.flush();
}

// actions: one thing, one live line that settles in place

/// Start an action's live line, in the present tense ("Stopping sandbox-x"). A log gets it as narration.
pub fn act(label: &str) {
    let mut state = ui();
    if state.mode == Mode::Plain {
        println!("intentic: {}…", as_narration(label));
        return;
    }
    settle(&mut state, Tone::Ok, None);
    state.index = None;
    state.numbered = false;
    state.label = label.to_string();
    state.detail.clear();
    state.step_started = Instant::now();
    state.frame = 0;
    repaint(&mut state);
    drop(state);
    start_spinner();
}

/// Settle the action as a past-tense sentence ("Stopped sandbox-x."), with how long it took.
pub fn done(verdict: &str) {
    let mut state = ui();
    if state.mode == Mode::Plain {
        println!("intentic: {verdict}");
        return;
    }
    if state.label.is_empty() {
        emit(&[settled_line(&state.pen(), Tone::Ok, None, verdict, "")]);
        return;
    }
    settle(&mut state, Tone::Ok, Some(verdict));
}

/// The commands a reader will want later, after an action or a report. A screen's footnote; a log has no use for one.
pub fn later(footnotes: &[(String, String)]) {
    let mut state = ui();
    if state.mode == Mode::Plain || footnotes.is_empty() {
        return;
    }
    settle(&mut state, Tone::Ok, None);
    emit(&footnote_lines(&state.pen(), footnotes));
}

// reports: read-only, the same glyph column without timings

/// A report's header: the title, the version stamp, and an optional dim scope line. Nothing in a log.
pub fn report(title: &str, scope: Option<&str>) {
    let mut state = ui();
    if state.mode == Mode::Plain {
        return;
    }
    settle(&mut state, Tone::Ok, None);
    emit(&heading_lines(
        &state.pen(),
        title,
        &stamp(),
        scope.unwrap_or_default(),
    ));
}

pub fn items(items: &[Item]) {
    let mut state = ui();
    if state.mode == Mode::Plain {
        for line in plain_item_lines(items) {
            println!("{line}");
        }
        return;
    }
    for line in item_lines(&state.pen(), items) {
        above(&mut state, &line);
    }
}

pub fn section(title: &str) {
    let mut state = ui();
    if state.mode == Mode::Plain {
        for line in plain_section_lines(title) {
            println!("{line}");
        }
        return;
    }
    for line in section_lines(&state.pen(), title) {
        above(&mut state, &line);
    }
}

/// Facts as key and value; `Key: value` lines in a log.
pub fn fields(fields: &[(String, String)]) {
    let mut state = ui();
    if state.mode == Mode::Plain {
        for line in plain_field_lines(fields) {
            println!("{line}");
        }
        return;
    }
    for line in field_lines(&state.pen(), fields) {
        above(&mut state, &line);
    }
}

/// A neutral one-line outcome: an empty report, nothing to do.
pub fn quiet(sentence: &str) {
    let mut state = ui();
    if state.mode == Mode::Plain {
        println!("intentic: {sentence}");
        return;
    }
    let line = quiet_line(&state.pen(), sentence);
    above(&mut state, &line);
}

/// The person said no. One line, everywhere the same.
pub fn cancelled() {
    let mut state = ui();
    if state.mode == Mode::Plain {
        println!("intentic: {CANCELLED}");
        return;
    }
    settle(&mut state, Tone::Skip, None);
    state.spinning = false;
    emit(&[quiet_line(&state.pen(), CANCELLED)]);
}

/// A line only a log reader gets: a plain sentence something downstream reads by name (`deviceUpdateStages.ts`, the
/// machine agent's `removed …` parser). Nothing on a screen, where the shapes above say the same thing.
pub fn plain(text: &str) {
    if mode() == Mode::Plain {
        println!("{text}");
    }
}

// questions

/// What [`confirm`] and friends return when nobody can answer — a stop, not a cancel, naming the flag that answers it.
fn nobody_to_answer(question: &str, flag: &str) -> crate::util::Fail {
    crate::util::Fail(explain(
        "Nothing was changed.",
        Some(&format!("nobody is at this terminal to answer: {question}")),
        Some(&format!("run it again with {flag}")),
    ))
}

/// Draw a question and read one line from the terminal. The live line steps aside while the person thinks, and comes
/// back once they have answered. `None` when there is no terminal.
fn ask_line(question: &str, consequence: &str, prompt: &str) -> Option<String> {
    ask_with(question, consequence, prompt, crate::tty::ask)
}

/// [`ask_line`] with the read itself chosen by the caller: a plain line, or one typed with echo off.
fn ask_with(
    question: &str,
    consequence: &str,
    prompt: &str,
    read: fn(&str) -> Option<String>,
) -> Option<String> {
    if !crate::tty::have_tty() {
        return None;
    }
    let (rich, was_suspended) = {
        let mut state = ui();
        let was = state.suspended;
        if state.mode == Mode::Rich {
            erase(&mut state);
            state.suspended = true;
            emit(&question_lines(&state.pen(), question, consequence));
            (true, was)
        } else {
            (false, was)
        }
    };
    let answer = if rich {
        read(&format!("     {prompt}"))
    } else {
        for line in consequence.lines() {
            crate::tty::say(line);
        }
        read(&format!("{question} {prompt}"))
    };
    // A caller that had handed the screen over (a restart request, a consent list) keeps it handed over.
    let mut state = ui();
    if rich && !was_suspended {
        state.suspended = false;
        repaint(&mut state);
    }
    answer
}

/// A yes/no question whose safe answer, `N`, is the default. The consequence is shown first, so the person decides
/// knowing what happens. `yes` is the `--yes` flag: it answers without asking. Nobody at the terminal is an error
/// that names `--yes`, never a silent no.
pub fn confirm(question: &str, consequence: &str, yes: bool) -> crate::util::Result<bool> {
    if yes {
        return Ok(true);
    }
    match ask_line(question, consequence, "[y/N] ") {
        Some(answer) => Ok(answer.trim_start().starts_with(['y', 'Y'])),
        None => Err(nobody_to_answer(question, "--yes")),
    }
}

/// For what cannot be undone: the person types `name`. `--yes` never answers this; `--confirm <name>` does, and only
/// with the right name.
pub fn confirm_typed(
    question: &str,
    consequence: &str,
    name: &str,
    confirmed: Option<&str>,
) -> crate::util::Result<bool> {
    if let Some(given) = confirmed {
        if given == name {
            return Ok(true);
        }
        return Err(crate::util::Fail(explain(
            "Nothing was deleted.",
            Some(&format!("--confirm names {given}, not {name}")),
            Some(&format!("run it again with --confirm {name}")),
        )));
    }
    // A batch is confirmed by its count, which the prompt then asks for by value; a name is asked for as a name.
    let prompt = if !name.is_empty() && name.chars().all(|c| c.is_ascii_digit()) {
        format!("Type {name} to confirm: ")
    } else {
        "Type its name to confirm: ".to_string()
    };
    match ask_line(question, consequence, &prompt) {
        Some(answer) => Ok(answer.trim() == name),
        None => Err(nobody_to_answer(question, &format!("--confirm {name}"))),
    }
}

/// A secret the person pastes (an API token): the question and what it is for, then a read with echo off. `None` when
/// nobody is at the terminal or the terminal cannot hide what is typed; callers stop and name the variable to set.
#[cfg(unix)]
pub fn secret(question: &str, consequence: &str) -> Option<String> {
    ask_with(
        question,
        consequence,
        "Paste it (it stays hidden): ",
        crate::tty::ask_secret,
    )
}

/// Pick from a numbered list: numbers ("1 3"), `a` for all when `all` is allowed, `q` or nothing to cancel. Returns
/// the picked indices, or `None` when the person cancelled.
pub fn pick(
    question: &str,
    choices: &[(String, String)],
    all: bool,
) -> crate::util::Result<Option<Vec<usize>>> {
    let listing = {
        let state = ui();
        if state.mode == Mode::Rich {
            pick_lines(&state.pen(), choices)
        } else {
            choices
                .iter()
                .enumerate()
                .map(|(index, (name, meta))| {
                    format!("  {}) {name}  {meta}", index + 1)
                        .trim_end()
                        .to_string()
                })
                .collect()
        }
    };
    let prompt = if all {
        r#"Numbers ("1 3"), a for all, or q to cancel: "#
    } else {
        "A number, or q to cancel: "
    };
    let mut consequence = listing.join("\n");
    for _ in 0..3 {
        let Some(answer) = ask_line_listing(question, &consequence, prompt) else {
            return Err(nobody_to_answer(question, "the names on the command line"));
        };
        match parse_picks(&answer, choices.len(), all) {
            Ok(picked) => return Ok(picked),
            Err(why) => consequence = format!("{}\n{why}", listing.join("\n")),
        }
    }
    Ok(None)
}

/// Pick ONE of a few outcomes, with `default` taken on Enter: the uninstall's "remove everything / keep my sandboxes".
/// Unlike [`pick`], whose Enter cancels, the default here is one of the rows, so a row that deletes anything must be
/// gated by its own typed confirmation after this (the protocol's "nothing irreversible on a default"). `q` cancels.
pub fn choose(
    question: &str,
    choices: &[(String, String)],
    default: usize,
) -> crate::util::Result<Option<usize>> {
    let listing = {
        let state = ui();
        if state.mode == Mode::Rich {
            pick_lines(&state.pen(), choices)
        } else {
            choices
                .iter()
                .enumerate()
                .map(|(index, (name, meta))| {
                    format!("  {}) {name}  {meta}", index + 1)
                        .trim_end()
                        .to_string()
                })
                .collect()
        }
    };
    let prompt = format!(
        "1-{} (Enter for {}), or q to cancel: ",
        choices.len(),
        default + 1
    );
    let mut consequence = listing.join("\n");
    for _ in 0..3 {
        let Some(answer) = ask_line_listing(question, &consequence, &prompt) else {
            return Err(nobody_to_answer(question, "a flag that answers it"));
        };
        match parse_choice(&answer, choices.len(), default) {
            Ok(picked) => return Ok(picked),
            Err(why) => consequence = format!("{}\n{why}", listing.join("\n")),
        }
    }
    Ok(None)
}

/// What a [`choose`] answer means: the row, `None` to cancel, or what was wrong. Pure.
fn parse_choice(
    answer: &str,
    count: usize,
    default: usize,
) -> std::result::Result<Option<usize>, String> {
    let answer = answer.trim();
    if answer.is_empty() {
        return Ok(Some(default));
    }
    if answer.eq_ignore_ascii_case("q") {
        return Ok(None);
    }
    match answer.parse::<usize>() {
        Ok(number) if (1..=count).contains(&number) => Ok(Some(number - 1)),
        _ => Err(format!("{answer} is not on the list.")),
    }
}

/// [`ask_line`] for a list: the rows are drawn as they are, not wrapped as a consequence sentence.
fn ask_line_listing(question: &str, listing: &str, prompt: &str) -> Option<String> {
    if !crate::tty::have_tty() {
        return None;
    }
    let (rich, was_suspended) = {
        let mut state = ui();
        let was = state.suspended;
        if state.mode == Mode::Rich {
            erase(&mut state);
            state.suspended = true;
            let mut lines = question_lines(&state.pen(), question, "");
            lines.extend(listing.lines().map(str::to_string));
            emit(&lines);
            (true, was)
        } else {
            (false, was)
        }
    };
    let answer = if rich {
        crate::tty::ask(&format!("     {prompt}"))
    } else {
        crate::tty::say(question);
        for line in listing.lines() {
            crate::tty::say(line);
        }
        crate::tty::ask(prompt)
    };
    // A caller that had handed the screen over (a restart request, a consent list) keeps it handed over.
    let mut state = ui();
    if rich && !was_suspended {
        state.suspended = false;
        repaint(&mut state);
    }
    answer
}

/// What a pick answer means: `None` to cancel, the zero-based indices otherwise, or the sentence saying what was wrong.
fn parse_picks(
    answer: &str,
    count: usize,
    all: bool,
) -> std::result::Result<Option<Vec<usize>>, String> {
    let answer = answer.trim();
    if answer.is_empty() || answer.eq_ignore_ascii_case("q") {
        return Ok(None);
    }
    if all && answer.eq_ignore_ascii_case("a") {
        return Ok(Some((0..count).collect()));
    }
    let mut picked = Vec::new();
    for token in answer
        .split(|c: char| c.is_whitespace() || c == ',')
        .filter(|t| !t.is_empty())
    {
        match token.parse::<usize>() {
            Ok(number) if (1..=count).contains(&number) => {
                if !picked.contains(&(number - 1)) {
                    picked.push(number - 1);
                }
            }
            _ => return Err(format!("{token} is not on the list.")),
        }
    }
    if !all && picked.len() > 1 {
        return Err("Pick one.".to_string());
    }
    Ok(Some(picked))
}

/// A label as plain narration: lower-cased unless its first word is a name ("ic", "Docker" stay as they are).
fn as_narration(label: &str) -> String {
    let first = label.split(' ').next().unwrap_or_default();
    let mut letters = first.chars();
    let lead = letters.next();
    let is_word = first.chars().count() > 1
        && letters.all(|c| !c.is_uppercase())
        && !matches!(first, "Docker" | "Intentic" | "WSL" | "Windows");
    match lead {
        Some(lead) if is_word => {
            lead.to_lowercase().collect::<String>() + &label[lead.len_utf8()..]
        }
        _ => label.to_string(),
    }
}

// the live line

/// Turn the running step into a settled line above the cursor. Its duration is the point: afterwards a
/// four-minute pull and a half-second check look identical, and neither the user nor whoever reads their
/// pasted transcript can tell which part was slow. A failed step settles as failed, so the reader sees where the
/// run stopped; `label` replaces the running words (an action settles as its past-tense verdict).
fn settle(state: &mut State, tone: Tone, label: Option<&str>) {
    if state.label.is_empty() {
        return;
    }
    erase(state);
    if let Some(at) = state.index {
        state.behind += state.plan[at].weight;
    }
    let took = human_duration(state.step_started.elapsed());
    let ordinal = state.numbered.then_some(state.ordinal);
    let shown = label
        .map(str::to_string)
        .unwrap_or_else(|| state.label.clone());
    println!(
        "{}",
        settled_line(&state.pen(), tone, ordinal, &shown, &took)
    );
    state.label.clear();
    state.detail.clear();
}

/// Print something ABOVE the live line: erase, write, redraw.
fn above(state: &mut State, text: &str) {
    erase(state);
    println!("{text}");
    repaint(state);
}

fn erase(state: &mut State) {
    if !state.live {
        return;
    }
    let mut out = crate::answer::stdout();
    // Spaces rather than an erase-to-end-of-line escape: this is the one repaint that has to work on a
    // console that refused virtual-terminal processing, where an escape would print as literal text. One short of
    // the width, as the live line is: a console that wraps on reaching the last column would push this a row down.
    let _ = write!(
        out,
        "\r{:width$}\r",
        "",
        width = state.width.saturating_sub(1)
    );
    let _ = out.flush();
    state.live = false;
}

fn repaint(state: &mut State) {
    if state.mode == Mode::Plain || state.suspended || state.label.is_empty() {
        return;
    }
    let spinner = state.glyphs.spinner[state.frame % state.glyphs.spinner.len()];
    let elapsed = human_duration(state.step_started.elapsed());
    let right = match remaining(state) {
        Some(left) if state.step_started.elapsed() >= Duration::from_secs(5) => {
            format!("{elapsed} · ~{left} left")
        }
        _ => elapsed,
    };
    let text = live_line(
        &state.pen(),
        spinner,
        state.numbered.then_some(state.ordinal),
        &state.label,
        &state.detail,
        &right,
    );
    let mut out = crate::answer::stdout();
    let _ = write!(out, "\r{text}");
    let _ = out.flush();
    state.live = true;
}

/// Repaint on a timer so a wait is never mistaken for a hang. Every wait in this binary blocks (on a
/// subprocess, a lock, a channel or a deadline), so the tick cannot come from the flow itself; the thread is a
/// daemon and dies with the process.
fn start_spinner() {
    {
        let mut state = ui();
        if state.mode == Mode::Plain || state.spinning {
            return;
        }
        state.spinning = true;
    }
    // allow(product-polling): the spinner's frames, a display that moves so a wait is never mistaken for a hang; only on a terminal, and only while a step is live.
    std::thread::spawn(|| loop {
        std::thread::sleep(Duration::from_millis(110));
        let mut state = ui();
        if !state.spinning {
            return;
        }
        state.frame = state.frame.wrapping_add(1);
        repaint(&mut state);
    });
}

// estimates

/* A FRACTION, NOT A TALLY OF FINISHED LAYERS. */
pub(crate) fn pull_percent(layers: &BTreeMap<String, f32>, floor: u32) -> u32 {
    if layers.is_empty() {
        return floor;
    }
    let sum: f32 = layers.values().sum();
    let percent = ((sum / layers.len() as f32) * 100.0).round() as u32;
    floor.max(percent.min(99))
}

/// Time left, as a human phrase, from the plan's remaining weight and the pace this run has actually kept.
/// Clamped, because one slow step on a fast machine (or the reverse) should nudge the estimate rather than
/// replace it — an estimate that swings is worse than a rough one that holds still. `None` while there is not
/// yet enough evidence to say anything, and below the threshold where a countdown stops helping.
fn estimate(total: u32, consumed: f32, elapsed: f32) -> Option<String> {
    if total == 0 || consumed < 1.0 {
        return None;
    }
    let pace = (elapsed / consumed).clamp(0.5, 3.0);
    let left = ((total as f32 - consumed) * pace).max(0.0);
    if left < 20.0 {
        return None;
    }
    Some(human_duration(Duration::from_secs_f32(left)))
}

/// How far into the running step we are, 0..1. Docker's layers when there are any — real progress through
/// the biggest download in the install — and otherwise the clock against this step's own weight, capped
/// short of the end, because a timer that reaches 100% is an estimate claiming a step is finished when the
/// only thing that knows is the flow, which has not said so.
fn step_fraction(state: &State) -> f32 {
    if !state.layers.is_empty() {
        let sum: f32 = state.layers.values().sum();
        return sum / state.layers.len() as f32;
    }
    let Some(at) = state.index else {
        return 0.0;
    };
    let weight = state.plan[at].weight as f32;
    if weight <= 0.0 {
        return 0.0;
    }
    (state.step_started.elapsed().as_secs_f32() / weight).min(0.9)
}

/// This run's own numbers, handed to the pure [`estimate`] above.
fn remaining(state: &State) -> Option<String> {
    let total: u32 = state.plan.iter().map(|step| step.weight).sum();
    let inside = state.plan[state.index?].weight as f32 * step_fraction(state);
    estimate(
        total,
        state.behind as f32 + inside,
        state.started.elapsed().as_secs_f32(),
    )
}

/// A duration as a person would say it: precise while that's interesting, rounded once it isn't. Counted in whole
/// tenths and minutes, half up, as ui.ts's humanDuration counts them: floating point rounds 150 ms one way in an f32
/// and the other in a JavaScript number.
fn human_duration(elapsed: Duration) -> String {
    let millis = u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX / 2);
    let tenths = (millis + 50) / 100;
    if tenths < 100 {
        return format!("{}.{}s", tenths / 10, tenths % 10);
    }
    // 9.95 s rounds up to ten, which is read in whole seconds.
    let seconds = (millis / 1000).max(10);
    if seconds >= 90 {
        format!("{}m", (seconds + 30) / 60)
    } else {
        format!("{seconds}s")
    }
}

/// Fold `text` onto lines of at most `width`. Used for everything that SETTLES on the screen — a caution, a
/// check's note, a diagnosis — because truncating those loses the words that make them worth printing. Only
/// the live line truncates, and only because it is repainted and must never wrap.
///
/// A single word longer than the width is left to overflow: it is a URL or a container name, and breaking one
/// mid-token to protect a margin makes it unusable for the copy-paste it exists for.
fn wrap(text: &str, width: usize) -> Vec<String> {
    if width < 20 {
        return vec![text.to_string()];
    }
    let mut lines: Vec<String> = Vec::new();
    let mut current = String::new();
    for word in text.split_whitespace() {
        if current.is_empty() {
            current.push_str(word);
        } else if display_width(&current) + 1 + display_width(word) <= width {
            current.push(' ');
            current.push_str(word);
        } else {
            lines.push(std::mem::take(&mut current));
            current.push_str(word);
        }
    }
    if !current.is_empty() {
        lines.push(current);
    }
    if lines.is_empty() {
        lines.push(String::new());
    }
    lines
}

/// Clips to `limit` cells, marking the cut; used only on the repainted line, which must not wrap. Never cuts inside an
/// escape or a character, and keeps the escapes past the cut, so a colour reset still lands.
fn truncate(text: &str, limit: usize) -> String {
    if display_width(text) <= limit {
        return text.to_string();
    }
    if limit <= 1 {
        return String::new();
    }
    let mut kept = String::new();
    let mut escapes = String::new();
    let mut cells = 0;
    let mut cut = false;
    for piece in pieces(text) {
        match piece {
            Err(escape) if cut => escapes.push_str(escape),
            Err(escape) => kept.push_str(escape),
            Ok(c) => {
                let cost = char_width(c);
                if cut || cells + cost > limit - 1 {
                    cut = true;
                } else {
                    kept.push(c);
                    cells += cost;
                }
            }
        }
    }
    format!("{kept}…{escapes}")
}

fn capitalize(text: &str) -> String {
    let trimmed = text.trim_end_matches(['…', '.', ' ']);
    let mut chars = trimmed.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
        None => String::new(),
    }
}

/* Docker pull output brackets the image-fetch step. */
fn is_pull_noise(line: &str) -> bool {
    let trimmed = line.trim();
    !trimmed.contains(char::is_whitespace)
        || trimmed
            .split_once(": ")
            .is_some_and(|(_, rest)| rest.starts_with("Pulling from "))
}

/// How far through one layer each of docker's states is. `Downloading` and `Extracting` are the two that take
/// time; the rest are announcements either side of them. Spawned without a terminal docker cannot draw its
/// bars and prints one line per layer per state change instead, which is better for us than the bars: no
/// cursor tricks to undo, and a layer's last word is its state.
pub(crate) fn parse_layer(line: &str) -> Option<(String, f32)> {
    let (id, rest) = line.trim_end().split_once(": ")?;
    if id.len() < 6 || !id.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    // A state may be followed by docker's own progress detail ("Downloading [===>  ] 12MB/45MB").
    let state = rest.split_once(" [").map(|(head, _)| head).unwrap_or(rest);
    let done = match state.trim() {
        "Pulling fs layer" | "Waiting" => 0.0,
        "Downloading" => 0.15,
        "Verifying Checksum" | "Download complete" => 0.6,
        "Extracting" => 0.8,
        "Pull complete" | "Already exists" => 1.0,
        _ => return None,
    };
    Some((id.to_string(), done))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_choice_takes_its_default_on_enter_and_cancels_on_q() {
        assert_eq!(parse_choice("", 2, 0), Ok(Some(0)));
        assert_eq!(parse_choice(" 2 ", 2, 0), Ok(Some(1)));
        assert_eq!(parse_choice("Q", 2, 0), Ok(None));
        assert!(parse_choice("3", 2, 0).is_err());
        assert!(parse_choice("1 2", 2, 0).is_err());
    }

    /* THE SETUP-PROGRESS RECORD every reader of these lines is tested against (desktop app, web, here). */
    fn progress_fixture() -> serde_json::Value {
        serde_json::from_str(include_str!(
            "../../../_shared/sandbox-run/src/setup-progress.fixture.json"
        ))
        .expect("the setup-progress fixture is JSON")
    }

    /* THE DESIGN SYSTEM'S SHAPES, held to the same file intentic-machine's layout.ts is tested against. */
    fn layout_fixture() -> serde_json::Value {
        serde_json::from_str(include_str!(
            "../../../_shared/sandbox-run/src/terminal-layout.fixture.json"
        ))
        .expect("the terminal-layout fixture is JSON")
    }

    fn draw(shape: &str, args: &serde_json::Value, width: usize) -> Vec<String> {
        let glyphs = if args["ascii"].as_bool() == Some(true) {
            &ASCII
        } else {
            &UNICODE
        };
        let pen = Pen {
            color: false,
            glyphs,
            width,
        };
        let text = |key: &str| args[key].as_str().unwrap_or_default().to_string();
        let tone = || match args["tone"].as_str().expect("a tone") {
            "ok" => Tone::Ok,
            "fail" => Tone::Fail,
            "warn" => Tone::Warn,
            "skip" => Tone::Skip,
            other => panic!("the fixture names a tone ui.rs does not draw: {other}"),
        };
        let pairs = |key: &str| -> Vec<(String, String)> {
            args[key]
                .as_array()
                .expect("pairs")
                .iter()
                .map(|pair| {
                    (
                        pair[0].as_str().expect("a first").to_string(),
                        pair[1].as_str().expect("a second").to_string(),
                    )
                })
                .collect()
        };
        let items = || -> Vec<Item> {
            args["items"]
                .as_array()
                .expect("items")
                .iter()
                .map(|item| {
                    let tone = match item["tone"].as_str().expect("a tone") {
                        "ok" => Tone::Ok,
                        "fail" => Tone::Fail,
                        "warn" => Tone::Warn,
                        _ => Tone::Skip,
                    };
                    Item::new(
                        tone,
                        item["name"].as_str().expect("a name"),
                        item["meta"].as_str().unwrap_or_default(),
                    )
                })
                .collect()
        };
        match shape {
            "heading" => heading_lines(&pen, &text("title"), &text("stamp"), &text("scope")),
            "planSummary" => vec![plan_summary(
                args["steps"].as_u64().expect("steps") as usize,
                args["seconds"].as_u64().expect("seconds") as u32,
            )],
            "settled" => vec![settled_line(
                &pen,
                tone(),
                args["ordinal"].as_u64().map(|ordinal| ordinal as usize),
                &text("label"),
                &text("took"),
            )],
            "verdict" => verdict_lines(&pen, tone(), &text("verdict"), &text("took")),
            "footnotes" => footnote_lines(&pen, &pairs("footnotes")),
            "row" => row_lines(&pen, tone(), &text("name"), &text("note")),
            "plainRow" => vec![plain_row_line(tone(), &text("name"), &text("note"))],
            "items" => item_lines(&pen, &items()),
            "plainItems" => plain_item_lines(&items()),
            "section" => section_lines(&pen, &text("title")),
            "plainSection" => plain_section_lines(&text("title")),
            "fields" => field_lines(&pen, &pairs("fields")),
            "plainFields" => plain_field_lines(&pairs("fields")),
            "quiet" => vec![quiet_line(&pen, &text("sentence"))],
            "question" => question_lines(&pen, &text("question"), &text("consequence")),
            "explain" => explain(
                &text("headline"),
                args["problem"].as_str(),
                args["fix"].as_str(),
            )
            .split('\n')
            .map(str::to_string)
            .collect(),
            "stop" => stop_lines(&pen, &text("message")),
            "pick" => pick_lines(&pen, &pairs("items")),
            "live" => vec![live_line(
                &pen,
                args["spinner"].as_str().unwrap_or(pen.glyphs.spinner[0]),
                args["ordinal"].as_u64().map(|ordinal| ordinal as usize),
                &text("label"),
                &text("detail"),
                &text("took"),
            )],
            "duration" => vec![human_duration(Duration::from_millis(
                args["ms"].as_u64().expect("ms"),
            ))],
            "width" => vec![display_width(&text("text")).to_string()],
            "widths" => vec![text("codepoints")
                .split(' ')
                .map(|point| {
                    let point = u32::from_str_radix(point, 16).expect("a hex code point");
                    char_width(char::from_u32(point).expect("a character")).to_string()
                })
                .collect()],
            "truncate" => vec![truncate(
                &text("text"),
                args["limit"].as_u64().expect("a limit") as usize,
            )],
            other => panic!("the fixture names a shape ui.rs does not draw: {other}"),
        }
    }

    #[test]
    fn every_shape_is_drawn_as_the_shared_fixture_says() {
        let fixture = layout_fixture();
        let width = fixture["width"].as_u64().expect("a width") as usize;
        let cases = fixture["cases"].as_array().expect("cases");
        assert!(
            cases.len() > 20,
            "the fixture has to cover the shapes to prove anything"
        );
        for (index, case) in cases.iter().enumerate() {
            let shape = case["shape"].as_str().expect("a shape");
            let expected: Vec<String> = case["lines"]
                .as_array()
                .expect("lines")
                .iter()
                .map(|line| line.as_str().expect("a line").to_string())
                .collect();
            // A case may draw at its own width (a narrow terminal's live line); the rest share the fixture's.
            let width = case["args"]["width"]
                .as_u64()
                .map_or(width, |own| own as usize);
            assert_eq!(
                draw(shape, &case["args"], width),
                expected,
                "case {index}: {shape}"
            );
        }
    }

    #[test]
    fn a_pick_reads_numbers_all_and_cancel() {
        assert_eq!(parse_picks("", 3, true), Ok(None));
        assert_eq!(parse_picks(" q ", 3, true), Ok(None));
        assert_eq!(parse_picks("a", 3, true), Ok(Some(vec![0, 1, 2])));
        assert_eq!(parse_picks("3 1,3", 3, true), Ok(Some(vec![2, 0])));
        assert!(parse_picks("4", 3, true).is_err());
        assert!(parse_picks("a", 3, false).is_err());
        assert!(parse_picks("1 2", 3, false).is_err());
    }

    #[test]
    fn narration_lowercases_words_and_leaves_names() {
        assert_eq!(as_narration("Stopping sandbox-x"), "stopping sandbox-x");
        assert_eq!(as_narration("Docker is starting"), "Docker is starting");
        assert_eq!(as_narration("WSL is updating"), "WSL is updating");
        assert_eq!(as_narration("ic is downloading"), "ic is downloading");
    }

    #[test]
    fn a_typed_confirmation_takes_only_the_right_name() {
        assert!(matches!(
            confirm_typed("Delete it?", "", "sandbox-a", Some("sandbox-a")),
            Ok(true)
        ));
        let wrong = confirm_typed("Delete it?", "", "sandbox-a", Some("sandbox-b"));
        assert!(matches!(&wrong, Err(fail) if fail.0.contains("--confirm sandbox-a")));
    }

    #[test]
    fn layer_lines_read_as_the_shared_record_says() {
        let fixture = progress_fixture();
        for case in fixture["layers"].as_array().expect("layers") {
            let line = case["line"].as_str().expect("line");
            let expected = case["id"]
                .as_str()
                .map(|id| (id.to_string(), case["done"].as_f64().expect("done") as f32));
            assert_eq!(parse_layer(line), expected, "{line:?}");
        }
        for (state, done) in fixture["layerDone"].as_object().expect("layerDone") {
            assert_eq!(
                parse_layer(&format!("abcdef123456: {state}")),
                Some((
                    "abcdef123456".to_string(),
                    done.as_f64().expect("a number") as f32
                )),
                "{state}"
            );
        }
    }

    /// The string literal each `<marker>` in `source` opens with, wherever a call or a field names a phase.
    fn phases_named(source: &str, marker: &str) -> Vec<String> {
        source
            .match_indices(marker)
            // A whole name, not the end of a longer one (`looks_like_a_step(` is a test's, not an announcement).
            .filter(|(at, _)| {
                !source[..*at]
                    .chars()
                    .next_back()
                    .is_some_and(|before| before.is_alphanumeric() || before == '_')
            })
            .filter_map(|(at, _)| {
                let rest = source[at + marker.len()..].trim_start();
                let literal = rest.strip_prefix('"')?;
                Some(literal[..literal.find('"')?].to_string())
            })
            .collect()
    }

    #[test]
    fn every_phase_ic_announces_is_one_the_shared_record_lists() {
        let fixture = progress_fixture();
        let known: Vec<&str> = fixture["phases"]
            .as_array()
            .expect("phases")
            .iter()
            .map(|phase| phase.as_str().expect("a phase id"))
            .collect();
        let mut named = Vec::new();
        for source in [
            include_str!("sandbox/connect.rs"),
            include_str!("platform.rs"),
            include_str!("prepare/mod.rs"),
            include_str!("runner.rs"),
        ] {
            // The marker lines (`step`) and ic's own plan (`phase:`); the platform report's stages are a vocabulary
            // of its own (it has a `done`), so `reporter.stage` is not read here.
            for marker in ["step(", "phase: "] {
                named.extend(phases_named(source, marker));
            }
        }
        // The scan has to find the flow's phases at all, or it proves nothing about them.
        for expected in [
            "preflight",
            "claiming-code",
            "pulling-image",
            "connecting-machine",
            "checking-docker",
        ] {
            assert!(
                named.iter().any(|phase| phase == expected),
                "the scan missed {expected}: {named:?}"
            );
        }
        for phase in &named {
            assert!(
                known.contains(&phase.as_str()),
                "ic announces `{phase}`, which setup-progress.fixture.json does not list"
            );
        }
    }

    #[test]
    fn layer_lines_are_recognised_and_ordinary_output_is_not() {
        assert_eq!(
            parse_layer("6e3729cf69e0: Pull complete"),
            Some(("6e3729cf69e0".to_string(), 1.0))
        );
        assert_eq!(
            parse_layer("a1f1879bd7bf: Downloading [====>    ]  12.3MB/45.6MB"),
            Some(("a1f1879bd7bf".to_string(), 0.15))
        );
        assert_eq!(
            parse_layer("c4e6c4d4ab21: Already exists"),
            Some(("c4e6c4d4ab21".to_string(), 1.0))
        );
        // Everything that is not a layer must fall through to the terminal — an "unauthorized" here is the
        // whole diagnosis of a failed pull, and swallowing it would leave the user with a silent stop.
        assert_eq!(parse_layer("Status: Downloaded newer image for x"), None);
        assert_eq!(parse_layer("stable: Pulling from intentic/sandbox"), None);
        assert_eq!(parse_layer("Digest: sha256:6a1f0e4b"), None);
        assert_eq!(parse_layer("error: unauthorized"), None);
        assert_eq!(parse_layer(""), None);
        // A short or non-hex prefix is somebody's prose with a colon in it, not a layer.
        assert_eq!(parse_layer("note: Waiting"), None);
        assert_eq!(parse_layer("abc: Waiting"), None);
    }

    #[test]
    fn a_pulls_bracketing_lines_are_debris_and_its_diagnoses_are_not() {
        // What the step label already says.
        assert!(is_pull_noise("stable: Pulling from intentic/sandbox"));
        assert!(is_pull_noise("ghcr.io/intentic/sandbox:stable"));
        assert!(is_pull_noise("   "));
        // What a person needs. Swallowing any of these would turn a failed pull into a silent stop.
        assert!(!is_pull_noise("error: unauthorized"));
        assert!(!is_pull_noise("Status: Downloaded newer image for x"));
        assert!(!is_pull_noise("Digest: sha256:abc"));
        assert!(!is_pull_noise(
            "denied: requested access to the resource is denied"
        ));
        // A layer report is absorbed by the readout rather than by this rule — it has spaces.
        assert!(!is_pull_noise("6e3729cf69e0: Pull complete"));
    }

    #[test]
    fn durations_read_as_a_person_would_say_them() {
        assert_eq!(human_duration(Duration::from_millis(400)), "0.4s");
        assert_eq!(human_duration(Duration::from_secs(9)), "9.0s");
        assert_eq!(human_duration(Duration::from_secs(42)), "42s");
        assert_eq!(human_duration(Duration::from_secs(89)), "89s");
        assert_eq!(human_duration(Duration::from_secs(90)), "2m");
        assert_eq!(human_duration(Duration::from_secs(291)), "5m");
        // Whole tenths, half up, in integers, as ui.ts counts them: the f32 said 0.2s for 150 ms where ui.ts's float
        // said 0.1s, and 1.0s for 1050 ms where ui.ts said 1.1s.
        let read = |ms: u64| human_duration(Duration::from_millis(ms));
        assert_eq!(
            [150, 250, 1050, 9949, 9950].map(read),
            ["0.2s", "0.3s", "1.1s", "9.9s", "10s"]
        );
    }

    #[test]
    fn the_live_line_never_reaches_the_last_column() {
        // The label used to be drawn whole and only the detail cut, by characters: a long label, or a short CJK one
        // (two cells a character), wrapped the repainted line, and a newline in it broke the line outright.
        let pen = Pen {
            color: false,
            glyphs: &UNICODE,
            width: 40,
        };
        for (label, detail) in [
            (
                "Disconnecting this device from https://swift-otter-4821.sandboxes.intentic.dev",
                "asking",
            ),
            ("同步文件夹到沙箱", "正在复制项目文件夹中的所有文件和目录"),
            ("Working", "line one\nline two\tand a tab\r"),
        ] {
            let line = live_line(&pen, "⠋", Some(3), label, detail, "12s · ~3m left");
            assert_eq!(display_width(&line), 39, "{line:?}");
            assert!(!line.contains(['\n', '\r', '\t']), "{line:?}");
        }
        // In colour the escapes are not cells, and a cut never lands inside one.
        let pen = Pen {
            color: true,
            glyphs: &UNICODE,
            width: 30,
        };
        let line = live_line(
            &pen,
            "⠋",
            None,
            "下载镜像文件下载镜像文件下载镜像文件",
            "",
            "0.4s",
        );
        assert_eq!(display_width(&line), 29, "{line:?}");
        assert_eq!(line.matches("\x1b[").count(), 4, "{line:?}");
    }

    #[test]
    fn width_is_counted_in_terminal_cells() {
        assert_eq!(display_width("plain"), 5);
        assert_eq!(display_width("下载镜像"), 8);
        assert_eq!(display_width("e\u{301}"), 1);
        assert_eq!(display_width("😀"), 2);
        assert_eq!(display_width("\x1b[31mred\x1b[0m"), 3);
        assert_eq!(truncate("下载镜像文件", 6), "下载…");
        assert_eq!(
            truncate("\x1b[2mhello world\x1b[0m", 6),
            "\x1b[2mhello…\x1b[0m"
        );
        assert_eq!(pad_to("😀", 4), "😀  ");
        assert_eq!(clean("a\nb\tc\x1b[2md"), "a b c\x1b[2md");
    }

    #[test]
    fn the_terminal_width_is_trusted_and_never_inflated() {
        assert_eq!(width_from(Some(30), None), 30);
        assert_eq!(width_from(Some(30), Some("200")), 30);
        assert_eq!(width_from(None, Some("50")), 50);
        assert_eq!(width_from(None, Some(" 64 ")), 64);
        // COLUMNS=30 used to read as 80, and a 30-column terminal then wrapped every repaint.
        assert_eq!(width_from(None, Some("30")), 30);
        assert_eq!(width_from(None, Some("wide")), 80);
        assert_eq!(width_from(None, None), 80);
        assert_eq!(width_from(Some(0), None), 80);
        // Clamped only so a budget cannot reach zero, and so a line stays readable on a very wide one.
        assert_eq!(width_from(Some(8), None), 20);
        assert_eq!(width_from(Some(400), None), 120);
    }

    #[test]
    fn the_locale_is_read_as_posix_reads_it() {
        let env = |pairs: &'static [(&'static str, &'static str)]| {
            move |name: &str| {
                pairs
                    .iter()
                    .find(|(key, _)| *key == name)
                    .map(|(_, value)| value.to_string())
            }
        };
        assert!(locale_is_utf8(env(&[])));
        assert!(locale_is_utf8(env(&[("LANG", "en_US.UTF-8")])));
        assert!(!locale_is_utf8(env(&[("LANG", "C")])));
        assert!(!locale_is_utf8(env(&[
            ("LC_ALL", "C"),
            ("LANG", "en_US.UTF-8")
        ])));
        assert!(locale_is_utf8(env(&[
            ("LC_CTYPE", "de_DE.utf8"),
            ("LANG", "C")
        ])));
        // An empty variable is unset: LC_ALL="" defers to LANG rather than meaning "no locale, draw Unicode".
        assert!(!locale_is_utf8(env(&[("LC_ALL", ""), ("LANG", "C")])));
        assert!(locale_is_utf8(env(&[
            ("LC_ALL", ""),
            ("LC_CTYPE", ""),
            ("LANG", "en_US.UTF-8")
        ])));
    }

    #[test]
    fn truncation_never_exceeds_its_budget() {
        // The live line is repainted with a carriage return; one character over the width wraps it and every
        // later repaint lands on the wrong row.
        assert_eq!(truncate("hello", 10), "hello");
        assert_eq!(truncate("hello", 5), "hello");
        assert_eq!(display_width(&truncate("hello", 4)), 4);
        assert_eq!(truncate("hello", 1), "");
        assert_eq!(truncate("hello", 0), "");
        // Multi-byte characters are counted as cells, not bytes.
        assert_eq!(display_width(&truncate("★★★★★", 3)), 3);
    }

    fn layers(fractions: &[f32]) -> BTreeMap<String, f32> {
        fractions
            .iter()
            .enumerate()
            .map(|(index, done)| (format!("layer{index}"), *done))
            .collect()
    }

    #[test]
    fn the_pull_readout_advances_even_when_docker_under_reports() {
        // The measured case this exists for: six layers announced, only three ever reported `Pull complete`.
        // A completion tally shows "3 of 6" and freezes; the average keeps climbing off the other three.
        let stalled = layers(&[1.0, 1.0, 1.0, 0.6, 0.6, 0.8]);
        assert_eq!(pull_percent(&stalled, 0), 83);
        // Empty is not zero — it is "nothing measured yet", and must not drag a running readout back down.
        assert_eq!(pull_percent(&BTreeMap::new(), 42), 42);
    }

    #[test]
    fn the_pull_readout_never_goes_backwards_when_a_layer_appears() {
        // Docker announces layers as it discovers them, so the honest average FALLS the moment a new one
        // lands at zero. A progress readout that rewinds costs more trust than the precision it buys.
        let four_done = layers(&[1.0, 1.0]);
        let settled = pull_percent(&four_done, 0);
        assert_eq!(settled, 99, "two finished layers, capped below 100");
        let newcomer = layers(&[1.0, 1.0, 0.0]);
        assert_eq!(
            pull_percent(&newcomer, settled),
            settled,
            "a third layer at zero must not rewind the readout"
        );
    }

    #[test]
    fn the_pull_readout_stops_short_of_a_hundred() {
        // Only the flow knows a step finished, and the tick is what says so. A readout that reaches 100 while
        // the step is still running is the same lie as a timer that fills.
        assert_eq!(pull_percent(&layers(&[1.0, 1.0, 1.0]), 0), 99);
    }

    #[test]
    fn the_estimate_holds_still_rather_than_swinging() {
        // Half the work done in half the budgeted time: the remainder is quoted at the observed pace.
        assert_eq!(estimate(400, 200.0, 100.0).as_deref(), Some("2m"));
        // A machine three times slower than the plan expects is still only quoted at the 3x clamp, so one
        // stalled step cannot turn a five-minute install into an hour on screen.
        assert_eq!(estimate(400, 100.0, 6000.0).as_deref(), Some("15m"));
        // …and a machine far faster than the plan is floored at half, for the same reason in reverse: the
        // remaining 300 weight-seconds are quoted at 0.5x rather than the 0.01x this instant suggests.
        assert_eq!(estimate(400, 100.0, 1.0).as_deref(), Some("3m"));
    }

    #[test]
    fn the_estimate_stays_quiet_when_it_would_be_noise() {
        // Nothing consumed yet: any ratio here is division by almost nothing.
        assert_eq!(estimate(400, 0.0, 10.0), None);
        // No plan at all — the flows that announce steps without one still show a spinner, never a countdown.
        assert_eq!(estimate(0, 50.0, 10.0), None);
        // Under twenty seconds a countdown stops helping and starts being wrong on every repaint.
        assert_eq!(estimate(100, 95.0, 95.0), None);
    }

    #[test]
    fn wrapping_keeps_every_word_and_stays_inside_the_width() {
        let text = "the docker daemon is running, but this user can't talk to it right now";
        for width in [20, 32, 47, 80] {
            let lines = wrap(text, width);
            assert!(
                lines.iter().all(|line| line.chars().count() <= width),
                "width {width} overflowed: {lines:?}"
            );
            assert_eq!(
                lines.join(" "),
                text,
                "wrapping must not drop or reorder words at width {width}"
            );
        }
    }

    #[test]
    fn wrapping_leaves_an_unbreakable_token_whole() {
        // A URL or a container name is there to be copied; breaking one to protect a margin makes it useless.
        let long = "https://sandbox-3c469e9d6c58.intentic.dev/some/deep/path";
        assert_eq!(wrap(long, 30), vec![long.to_string()]);
        // A width too narrow to lay anything out is handed back untouched rather than shredded.
        assert_eq!(wrap("a b c", 5), vec!["a b c".to_string()]);
        assert_eq!(wrap("", 40), vec![String::new()]);
    }

    #[test]
    fn a_step_sentence_becomes_a_label_when_the_plan_does_not_carry_one() {
        assert_eq!(
            capitalize("creating the host SSH tunnel…"),
            "Creating the host SSH tunnel"
        );
        assert_eq!(capitalize("starting sandbox…"), "Starting sandbox");
        assert_eq!(capitalize(""), "");
    }
}
