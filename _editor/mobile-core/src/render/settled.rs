//! An answer still being written, read block by block. What of it is finished is rendered once and kept: its blocks, the
//! items of a list that goes on, the lines of a code block still open. Each new word renders only what follows, so a long
//! answer's costs what a short one's does, and one that is a single long block or list too.

use super::{Builder, CodeInk, Rendered};
use std::sync::Arc;

/// The start of a text that nothing written after it can change, and what it reads as.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Settled {
    source: String,
    /// The line it goes on with, which it was told finished by.
    next: String,
    rendered: Rendered,
    within: Within,
}

/// What the text goes on in where a [`Settled`] ends.
#[derive(Debug, Clone, Default, PartialEq)]
enum Within {
    /// Nothing: a block starts there.
    #[default]
    Between,
    /// A list, whose next item starts there: its mark, and that item's number unless it is one of bullets.
    List(u8, Option<u64>),
    /// A fenced block, whose lines so far are drawn.
    Code(Box<OpenCode>),
}

/// A fenced block at the margin that nothing has closed yet.
#[derive(Debug, Clone, PartialEq)]
struct OpenCode {
    fence: Fence,
    /// Where it starts in the text drawn, and its first span.
    start: usize,
    spans: usize,
    ink: CodeInk,
}

/// A fence left open: its mark, how many of them, and how far in it stands.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Fence {
    mark: u8,
    length: usize,
    margin: usize,
}

impl Fence {
    /// The fence `line` opens. Words between a mark and another on its line are code in a line of words.
    fn opened(line: &[u8]) -> Option<Fence> {
        let margin = line.iter().take_while(|&&byte| byte == b' ').count();
        let mark = *line
            .get(margin)
            .filter(|mark| matches!(mark, b'`' | b'~'))?;
        let length = line[margin..].iter().take_while(|&&b| b == mark).count();
        let inside = mark == b'`' && line[margin + length..].contains(&b'`');
        (length >= 3 && !inside).then_some(Fence {
            mark,
            length,
            margin,
        })
    }

    fn closed_by(&self, line: &[u8]) -> bool {
        let indent = line.iter().take_while(|&&byte| byte == b' ').count();
        let rest = &line[indent..];
        let run = rest.iter().take_while(|&&byte| byte == self.mark).count();
        run >= self.length
            && indent < self.margin + 4
            && rest[run..].iter().all(|byte| matches!(byte, b' ' | b'\t'))
    }
}

impl Settled {
    /// What `text` has settled, given what an earlier version of it `had`. `None` where nothing has, or where a part
    /// may still change what stands before it.
    pub fn of(had: Option<&Arc<Settled>>, text: &str) -> Option<Arc<Settled>> {
        let had = had.filter(|had| had.rest(text).is_some());
        let mut at = had.map_or(0, |had| had.source.len());
        // Built on once something is settled that was not.
        let mut now: Option<(Builder, Within)> = None;
        let begin = || {
            let mut builder = Builder::with_capacity(text.len() + 64);
            let within = had.map(|had| {
                builder.append(had.rendered.clone(), 0);
                had.within.clone()
            });
            (builder, within.unwrap_or_default())
        };
        loop {
            let within = now
                .as_ref()
                .map(|(_, within)| within)
                .or(had.map(|had| &had.within));
            let (list, open) = match within {
                Some(Within::List(mark, _)) => (Some(*mark), None),
                Some(Within::Code(open)) => (None, Some(open.fence)),
                _ => (None, None),
            };
            if let Some(fence) = open {
                let (lines, closed) = fence.lines(&text[at..])?;
                if lines > 0 || closed.is_some() {
                    let (builder, within) = now.get_or_insert_with(begin);
                    builder.go_on(within, &text[at..at + lines], closed.is_some());
                    at += lines + closed.unwrap_or(0);
                }
                if closed.is_none() {
                    break;
                }
                continue;
            }
            let cut = finished(text, at, list)?;
            if cut.at > at {
                let (builder, within) = now.get_or_insert_with(begin);
                let next = builder.blocks(&text[at..cut.at], within.number());
                *within = match cut.goes_on {
                    GoesOn::List(mark) => Within::List(mark, next),
                    _ => Within::Between,
                };
                at = cut.at;
            }
            let GoesOn::Code(fence) = cut.goes_on else {
                break;
            };
            let line = at + text[at..].find('\n')?;
            let language = text[at + fence.length..line].split_whitespace().next();
            let (builder, within) = now.get_or_insert_with(begin);
            builder.block(false);
            *within = Within::Code(Box::new(OpenCode {
                fence,
                start: builder.utf16(),
                spans: builder.spans.len(),
                ink: CodeInk::new(language.unwrap_or("")),
            }));
            at = line + 1;
        }
        let Some((builder, within)) = now else {
            return had.cloned();
        };
        let next = match within {
            Within::Code(_) => "",
            _ => text[at..].split_inclusive('\n').next().unwrap_or(""),
        };
        Some(Arc::new(Settled {
            source: text[..at].to_owned(),
            next: next.to_owned(),
            rendered: builder.finish(),
            within,
        }))
    }

    /// What of `text` is not settled, unless it is another text or goes on otherwise.
    pub fn rest<'a>(&self, text: &'a str) -> Option<&'a str> {
        text.strip_prefix(self.source.as_str())
            .filter(|rest| rest.starts_with(self.next.as_str()))
    }
}

impl Within {
    /// The next item's number, for a text that starts in a list: `None` in it for one of bullets.
    fn number(&self) -> Option<Option<u64>> {
        match self {
            Within::List(_, number) => Some(*number),
            _ => None,
        }
    }
}

impl Fence {
    /// How much of `text`, what follows in the open block, is whole lines of its code, and how long the line that then
    /// closes it is. `None` where a character stands in it that the parser reads as another.
    fn lines(&self, text: &str) -> Option<(usize, Option<usize>)> {
        let mut at = 0;
        for line in text.split_inclusive('\n') {
            if line.bytes().any(is_odd) {
                return None;
            }
            let Some(words) = line.strip_suffix('\n') else {
                break;
            };
            if self.closed_by(words.as_bytes()) {
                // Not every parser takes a tab after it for nothing.
                return (!words.contains('\t')).then_some((at, Some(line.len())));
            }
            at += line.len();
        }
        Some((at, None))
    }
}

/// What a code block's text would not hold as it is written.
fn is_odd(byte: u8) -> bool {
    matches!(byte, b'\r' | 0)
}

impl Builder {
    /// Takes in more whole lines of the open code block, and its end where that `closes`.
    fn go_on(&mut self, within: &mut Within, lines: &str, closes: bool) {
        let Within::Code(open) = within else {
            return;
        };
        self.code_lines(&mut open.ink, lines);
        if closes {
            self.end_code(open.start, open.spans);
            *within = Within::Between;
        }
    }

    /// [`Builder::markdown`] of a `text` whose start is `settled` already.
    pub fn markdown_after(&mut self, settled: &Settled, text: &str) {
        let Some(rest) = settled.rest(text) else {
            return self.markdown(text);
        };
        let Within::Code(open) = &settled.within else {
            self.append(settled.rendered.clone(), 0);
            self.blocks(rest, settled.within.number());
            return;
        };
        let Some((lines, closed)) = open.fence.lines(rest) else {
            return self.markdown(text);
        };
        let (lines, last) = rest.split_at(lines);
        // A last line still being written may be the one that closes it already, and one of a few spaces is read as its end.
        let ends = closed.is_some() || open.fence.closed_by(last.as_bytes());
        if ends && closed.is_none() && last.contains('\t') {
            return self.markdown(text);
        }
        let blank = last.len() < 4 && last.bytes().all(|byte| byte == b' ');
        let (start, spans) = (self.utf16() + open.start, self.spans.len() + open.spans);
        self.append(settled.rendered.clone(), 0);
        let mut ink = open.ink.clone();
        self.code_lines(&mut ink, lines);
        if !ends && !blank {
            self.code_lines(&mut ink, last);
        }
        self.end_code(start, spans);
        if let Some(length) = closed {
            self.markdown(&last[length..]);
        }
    }
}

/// How far a text is finished, and what it goes on in there.
#[derive(Debug, PartialEq)]
struct Cut {
    at: usize,
    goes_on: GoesOn,
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum GoesOn {
    Blocks,
    /// The next item of the list whose mark this is.
    List(u8),
    /// A fenced block at the margin, its first line whole.
    Code(Fence),
}

/// Whether a list is open at the margin.
#[derive(Clone, Copy)]
enum List {
    /// None is. `words`: the block being read is one that a list's item ends, a paragraph or a heading.
    No { words: bool },
    /// One is: its mark, and how far in its last item's own lines stand.
    Open { mark: u8, inner: usize },
    /// One may be.
    Unsure,
}

/// How far `text` is finished from `from`, where a block starts outside any other, or the next item of the list marked
/// `list`: up to the last line that starts a block of its own, or the list's next item, whatever follows. An HTML block may
/// run over an empty line, so nothing after one is known to be on its own. `None` with a link's definition in it, which
/// changes words anywhere.
fn finished(text: &str, from: usize, list: Option<u8>) -> Option<Cut> {
    let mut cut = Cut {
        at: from,
        goes_on: list.map_or(GoesOn::Blocks, GoesOn::List),
    };
    let mut list = match list {
        Some(mark) => List::Open { mark, inner: 0 },
        None => List::No { words: false },
    };
    // A fence that is not cut at: one set in, or in a list's item, which ends with the item.
    let mut fence: Option<(Fence, bool)> = None;
    let mut after_blank = true;
    // The blocks from here on may hold an empty line: nothing after is known to be on its own.
    let mut lost = false;
    let mut at = from;
    for line in text[from..].split_inclusive('\n') {
        let start = at;
        at += line.len();
        let bytes = line.trim_end_matches(['\n', '\r']).as_bytes();
        let indent = bytes.iter().take_while(|&&byte| byte == b' ').count();
        let rest = &bytes[indent..];
        let Some(&first) = rest.first() else {
            after_blank = true;
            continue;
        };
        let opened = after_blank;
        after_blank = false;
        let column = column(bytes);
        let own = matches!(list, List::Open { inner, .. } if column >= inner && inner > 0);
        if let Some((open, in_item)) = fence {
            if in_item && !own {
                // Its item's end cuts it off.
                fence = None;
            } else if !in_item && indent < open.margin {
                // One in an item that is not known of, or closed further out.
                lost = true;
                fence = None;
            } else {
                if open.closed_by(bytes) {
                    fence = None;
                    // As in [`Fence::lines`]: it may be open still.
                    lost |= bytes.contains(&b'\t');
                }
                continue;
            }
        }
        if defines(bytes) {
            return None;
        }
        if lost {
            continue;
        }
        let fenced = Fence::opened(bytes);
        if own {
            fence = fenced.map(|fenced| (fenced, true));
            continue;
        }
        let item = item(rest).filter(|_| column < 4);
        if column == 0
            && line.ends_with('\n')
            && let Some(fenced) = fenced
            && is_plain(&bytes[fenced.length..])
            && !text[start..].bytes().any(is_odd)
        {
            return Some(Cut {
                at: start,
                goes_on: GoesOn::Code(fenced),
            });
        }
        if let Some(item) = item {
            let goes_on = match list {
                List::Open { mark, .. } if mark == item.mark => GoesOn::List(mark),
                List::Open { .. } => GoesOn::Blocks,
                List::No { words } if opened || words && item.first => GoesOn::Blocks,
                _ => {
                    list = List::Unsure;
                    continue;
                }
            };
            if column == 0 {
                cut = Cut { at: start, goes_on };
            }
            let inner = column + item.inner;
            list = List::Open {
                mark: item.mark,
                inner,
            };
            // One that its marker's line opens stands as far in as its own lines.
            fence = Fence::opened(&rest[item.holds..]).map(|fenced| {
                let margin = inner;
                (Fence { margin, ..fenced }, true)
            });
            continue;
        }
        if column > 0 {
            // Set in, but not as far as an item's own lines are; or a block of its own set in.
            list = match list {
                List::No { words } if !marks(first) && !first.is_ascii_digit() => List::No {
                    words: is_words(bytes)
                        && if column < 4 {
                            words || opened
                        } else {
                            words && !opened
                        },
                },
                _ => List::Unsure,
            };
            fence = fenced.filter(|_| column < 4).map(|fenced| (fenced, false));
            lost = first == b'<';
            continue;
        }
        let by_itself = opened && (matches!(list, List::No { .. }) || alone(rest));
        if by_itself {
            cut = Cut {
                at: start,
                goes_on: GoesOn::Blocks,
            };
        }
        list = match list {
            // Nothing but marks so far, an item it may be for all that.
            _ if (marks(first) || first.is_ascii_digit()) && !alone(rest) => List::Unsure,
            List::No { words } => List::No {
                words: is_words(bytes) && (words || opened || first == b'#'),
            },
            _ if by_itself => List::No {
                words: is_words(bytes),
            },
            _ => List::Unsure,
        };
        fence = fenced.map(|fenced| (fenced, false));
        lost = first == b'<';
    }
    Some(cut)
}

/// How far in a line's words stand, a tab reaching to the next fourth column.
fn column(line: &[u8]) -> usize {
    let mut column = 0;
    for byte in line {
        match byte {
            b' ' => column += 1,
            b'\t' => column += 4 - column % 4,
            _ => break,
        }
    }
    column
}

/// Whether a line may define what a link elsewhere goes to, alone or in a quote or an item.
fn defines(line: &[u8]) -> bool {
    let inside = line.iter().position(|byte| {
        !matches!(
            byte,
            b' ' | b'\t' | b'>' | b'-' | b'+' | b'*' | b'.' | b')' | b'0'..=b'9'
        )
    });
    inside.is_some_and(|at| line[at] == b'[' && line[at..].windows(2).any(|two| two == b"]:"))
}

/// Whether what a fence says after its marks is read as it is written.
fn is_plain(info: &[u8]) -> bool {
    info.iter().all(|&byte| {
        (byte == b'\t' || byte >= b' ') && byte < 0x7F && !matches!(byte, b'\\' | b'&' | b'`')
    })
}

/// A line of a paragraph's words or a heading, and of nothing they could be with a line after them.
fn is_words(line: &[u8]) -> bool {
    let first = line.iter().find(|byte| **byte != b' ').copied();
    first.is_some_and(|first| {
        first.is_ascii_alphanumeric()
            || first >= 0x80
            || matches!(first, b'*' | b'_' | b'`' | b'#' | b'(' | b'"' | b'\'')
    }) && !line.contains(&b'|')
}

fn marks(byte: u8) -> bool {
    matches!(byte, b'-' | b'+' | b'*')
}

/// A list's item.
struct Item {
    /// What it is marked with: a list goes on while the mark is the same.
    mark: u8,
    /// Whether it may start a list right under a paragraph: a bullet, or the number one.
    first: bool,
    /// How far in its own lines stand, and where on this one its words start.
    inner: usize,
    holds: usize,
}

/// The item a line at the margin is, once it has words that make it one however it goes on: a line of marks alone may
/// turn out a rule, and one of a number a word.
fn item(line: &[u8]) -> Option<Item> {
    let digits = line.iter().take_while(|byte| byte.is_ascii_digit()).count();
    let mark = *line.get(digits)?;
    let ordered = (1..=9).contains(&digits) && matches!(mark, b'.' | b')');
    if !(ordered || digits == 0 && marks(mark)) {
        return None;
    }
    let after = &line[digits + 1..];
    let spaces = after.iter().take_while(|&&byte| byte == b' ').count();
    let words = &after[spaces..];
    if spaces == 0
        || words
            .iter()
            .all(|byte| matches!(byte, b' ' | b'\t' | b'-' | b'_' | b'*' | b'+' | b'|' | b':'))
        || words[0] == b'\t'
    {
        return None;
    }
    Some(Item {
        mark,
        first: digits == 0 || line[..digits] == *b"1",
        // Words further in than four are code, one space in.
        inner: digits + 1 + if spaces > 4 { 1 } else { spaces },
        holds: digits + 1 + spaces,
    })
}

/// Whether a line at the margin after an empty one starts a block of its own, however it goes on, though a list may be
/// open: not one that may be the list's next item.
fn alone(line: &[u8]) -> bool {
    let digits = line.iter().take_while(|byte| byte.is_ascii_digit()).count();
    match (line[digits..].first(), line.get(digits + 1)) {
        (Some(mark), after)
            if marks(*mark) && digits == 0 || matches!(mark, b'.' | b')') && digits > 0 =>
        {
            after.is_some_and(|after| !matches!(after, b' ' | b'\t'))
        }
        (Some(b'<' | b'['), _) => digits > 0,
        (first, _) => first.is_some(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::render::markdown;

    /// What an answer is made of, then what may trip a cut: lists that go on, start under a line and hold others, fences in
    /// them and left open, HTML over empty lines, a definition used before it, lines of marks that are a rule or a table's.
    const PARTS: &[&str] = &[
        "Reading the handler first, since the route and the job agree.\n\n",
        "**Bold** and `code` and [a link](https://a.dev/x) — done.\n\n",
        "## Heading\n",
        "- one\n- two\n\n",
        "1. first\n2. second\n\n",
        "```ts\nconst a = 1;\n\nconst b = 2;\n```\n\n",
        "> a quote\n> of two\n\n",
        "| a | b |\n| - | - |\n| 1 | 2 |\n\n",
        "É accent → 😀\n\n",
        "https://intentic.dev/docs and on\n",
        "\n",
        "\n",
        "\n\n",
        "- one\n\n- loose\n",
        "  under an item\n",
        "3. on\n",
        "- \n",
        "* star\n",
        "***\n",
        "---\n",
        "```\n",
        "- ```\n  x\n  ```\n",
        "  ```\n  in an item\n\n  ```\n",
        "~~~\n",
        "    indented\n",
        "> ```\n",
        "<details>\n",
        "<!-- a\n\nb -->\n",
        "Title\n===\n",
        "a [ref] b\n",
        "[ref]: https://ref.dev\n",
        "2024 was a year.\n",
        "## Files\n- a\n- b\n",
        "These:\n- one\n- two\n",
        "1. one\n2. two\n3. three\n",
        "5. on\n",
        "1) once\n",
        "- a\n  - b\n\t- c\n",
        " - shifted\n",
        "- - -\n",
        "- | -\n",
        "a | b\n",
        "  <!-- in\n",
        "```a`b\n",
        "```c```\n",
        "- [ref]: https://in.dev\n",
        "words\n",
        "    - deep\n",
        "- a\n\n  more\n\n- b\n",
        "\tcode\n",
        "> - quoted\n",
        "===\n",
        "- ~~~\n",
        "+ plus\n",
        "- ```sh\n  a\n  ```\n- b\n",
        "-\n",
        "```rust\nfn a() -> u8 { 1 }\n/* on\n",
        "over */\n\n",
        "~~~js\nlet a = `x\n",
        "```sh\ncat <<A\nb\n",
        "  \n",
        "- a\r\n",
        "``` c++ x\n",
        "```a&amp;b\n",
        "10. ten\n",
        "-     code\n",
        "# \n",
        "*emph* on\n",
        "```\t\n",
        "  set in\n",
    ];
    const ORDINARY: usize = 11;

    fn grown(settled: Option<&Settled>, text: &str) -> Rendered {
        let mut builder = Builder::default();
        match settled {
            Some(settled) => builder.markdown_after(settled, text),
            None => builder.markdown(text),
        }
        builder.finish()
    }

    /// Writes `text` a few characters at a time, each length read as the whole of it is; how often something was settled.
    fn write(text: &str, step: usize) -> usize {
        let mut settled = None;
        let mut some = 0;
        let mut to = 0;
        while to < text.len() {
            to = (to + step).min(text.len());
            while !text.is_char_boundary(to) {
                to += 1;
            }
            let now = &text[..to];
            settled = Settled::of(settled.as_ref(), now);
            assert_eq!(grown(settled.as_deref(), now), markdown(now), "{now:?}");
            some += usize::from(settled.is_some());
        }
        some
    }

    #[test]
    fn reads_as_the_whole_does_at_every_length() {
        let mut seed = 0x2545_F491_4F6C_DD1Du64;
        let mut some = 0;
        for round in 0..400 {
            let parts = if round % 3 != 0 {
                PARTS
            } else {
                &PARTS[..ORDINARY]
            };
            let mut text = String::new();
            for _ in 0..12 {
                seed ^= seed << 13;
                seed ^= seed >> 7;
                seed ^= seed << 17;
                text.push_str(parts[(seed % parts.len() as u64) as usize]);
            }
            some += write(&text, 3 + round % 4);
        }
        assert!(some > 4_000, "{some}");
    }

    /// Where `text` is cut, and how it reads there.
    fn cut(text: &str) -> Option<(usize, GoesOn)> {
        finished(text, 0, None).map(|cut| (cut.at, cut.goes_on))
    }

    #[test]
    fn keeps_what_is_finished_and_renders_the_rest() {
        let text = "One.\n\nTwo **bold**.\n\n```\ncode\n\nmore\n```\n\nThree";
        let settled = Settled::of(None, text).unwrap();
        assert_eq!(settled.source.len(), text.len() - "Three".len());
        assert_eq!(settled.rendered, markdown(&text[..text.len() - 5]));
        assert_eq!(cut("One [r].\n\nTwo\n\n[r]: x"), None);
        assert_eq!(cut("One [r].\n\n- [r]: x"), None, "in an item too");
        assert_eq!(cut("One.\n\n- a\n\n  b"), Some((6, GoesOn::Blocks)));
        assert_eq!(cut("One.\n\n- a\n\n- b"), Some((11, GoesOn::List(b'-'))));
        assert_eq!(cut("One:\n2. a"), Some((0, GoesOn::Blocks)), "words");
        assert_eq!(
            cut("- | -\nOne\n\n- b"),
            Some((0, GoesOn::Blocks)),
            "an item"
        );
        assert_eq!(Settled::of(Some(&settled), "Else"), None, "another text");
        let other = text.replace("Three", "- a");
        assert_eq!(Settled::of(Some(&settled), &other).unwrap().next, "- a");
    }

    #[test]
    fn a_long_list_and_a_long_code_block_settle_as_they_are_written() {
        let list: String = (1..100)
            .map(|n| format!("{n}. **step** {n}\n    - part\n"))
            .collect();
        let loose = list.replace("\n    -", "\n\n    -");
        let code: String = (1..100)
            .map(|n| format!("let a{n} = \"b\"; /* {n}\n */\n"))
            .collect();
        for (text, tail) in [
            (format!("Steps:\n{list}"), 40),
            (format!("Steps:\n\n{loose}"), 40),
            (format!("Code:\n```rust\n{code}"), 2),
            (format!("Code:\n```rust\n{code}```\nDone"), 5),
        ] {
            let settled = Settled::of(None, &text).unwrap();
            assert!(text.len() - settled.source.len() < tail, "{}", settled.next);
            assert_eq!(grown(Some(&settled), &text), markdown(&text));
            // As it was written, not only at its end.
            write(&text[..2000], 37);
        }
    }
}
