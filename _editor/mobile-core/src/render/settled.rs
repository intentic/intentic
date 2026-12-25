//! An answer still being written, read block by block. Its finished blocks are rendered once and kept; each new word
//! renders only what follows them, so a long answer's costs what a short one's does.

use super::{Builder, Rendered};
use std::sync::Arc;

/// The start of a text whose blocks nothing written after it can change, and what they read as.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Settled {
    source: String,
    rendered: Rendered,
}

impl Settled {
    /// What `text` has settled, given what an earlier version of it `had`. `None` where nothing has, or where a part
    /// may still change what stands before it.
    pub fn of(had: Option<&Arc<Settled>>, text: &str) -> Option<Arc<Settled>> {
        let had = had.filter(|had| text.starts_with(&had.source));
        let from = had.map_or(0, |had| had.source.len());
        let cut = finished(text, from)?;
        if cut == from {
            return had.cloned();
        }
        let mut builder = Builder::with_capacity(cut + 64);
        if let Some(had) = had {
            builder.append(had.rendered.clone(), 0);
        }
        builder.markdown(&text[from..cut]);
        Some(Arc::new(Settled {
            source: text[..cut].to_owned(),
            rendered: builder.finish(),
        }))
    }
}

impl Builder {
    /// [`Builder::markdown`] of a `text` whose start is `settled` already.
    pub fn markdown_after(&mut self, settled: &Settled, text: &str) {
        let Some(rest) = text.strip_prefix(settled.source.as_str()) else {
            return self.markdown(text);
        };
        self.append(settled.rendered.clone(), 0);
        self.markdown(rest);
    }
}

/// How far `text` is finished from `from`, the start of a block outside any other: up to the last line that starts a
/// block of its own whatever follows. That is one after an empty line, at the margin, that is no list item's, since a
/// list may go on after an empty line and a fence or an HTML block runs over one. `None` with a link's definition in
/// it, which changes words anywhere.
fn finished(text: &str, from: usize) -> Option<usize> {
    let mut cut = from;
    let mut fence: Option<(u8, usize, usize)> = None;
    let mut after_blank = false;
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
        let run = rest.iter().take_while(|&&byte| byte == first).count();
        if let Some((mark, length, margin)) = fence {
            if indent < margin {
                // An item's fence that its item's end cut off, or was closed further out: which is not known here.
                lost = true;
                fence = None;
            } else {
                let closes = first == mark
                    && run >= length
                    && indent < margin + 4
                    && rest[run..].iter().all(|byte| matches!(byte, b' ' | b'\t'));
                if closes {
                    fence = None;
                }
                continue;
            }
        }
        if first == b'[' && line.contains("]:") {
            return None;
        }
        if lost {
            continue;
        }
        if opened && indent == 0 && alone(rest) {
            cut = start;
        }
        if indent < 4 && matches!(first, b'`' | b'~') && run >= 3 {
            fence = Some((first, run, indent));
        } else if first == b'<' {
            lost = true;
        }
    }
    Some(cut)
}

/// Whether a line at the margin that starts so starts a block of its own, however it goes on: words, a heading, a
/// quote, a table, a fence or words in bold, and not what may be a list's next item.
fn alone(line: &[u8]) -> bool {
    match line[0] {
        b'*' => {
            line.len() > 2
                && line[1] == b'*'
                && (line[2].is_ascii_alphanumeric() || line[2] >= 0x80)
        }
        b'-' | b'+' | b'<' | b'[' | b'\t' => false,
        first => !first.is_ascii_digit(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::render::markdown;

    /// What an answer is made of, then what may trip a cut: lists that go on, fences in them and left open, HTML over
    /// empty lines, a definition used before it.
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
    ];
    const ORDINARY: usize = 11;

    fn whole(text: &str) -> Rendered {
        markdown(text)
    }

    fn grown(settled: Option<&Settled>, text: &str) -> Rendered {
        let mut builder = Builder::default();
        match settled {
            Some(settled) => builder.markdown_after(settled, text),
            None => builder.markdown(text),
        }
        builder.finish()
    }

    #[test]
    fn reads_as_the_whole_does_at_every_length() {
        let mut seed = 0x2545_F491_4F6C_DD1Du64;
        let mut settled_some = 0;
        for round in 0..200 {
            let parts = if round % 2 == 0 {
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
            let mut settled = None;
            let mut to = 0;
            while to < text.len() {
                to = (to + 5).min(text.len());
                while !text.is_char_boundary(to) {
                    to += 1;
                }
                let now = &text[..to];
                settled = Settled::of(settled.as_ref(), now);
                assert_eq!(grown(settled.as_deref(), now), whole(now), "{now:?}");
                settled_some += usize::from(settled.is_some());
            }
        }
        assert!(settled_some > 2_000, "{settled_some}");
    }

    #[test]
    fn keeps_what_is_finished_and_renders_the_rest() {
        let text = "One.\n\nTwo **bold**.\n\n```\ncode\n\nmore\n```\n\nThree";
        assert_eq!(finished(text, 0), Some(text.len() - "Three".len()));
        assert_eq!(
            finished("One.\n\n- a\n\n- b", 0),
            Some(0),
            "a list may go on"
        );
        assert_eq!(
            finished("One.\n\n```\na\n\nb", 0),
            Some(6),
            "a fence is open"
        );
        assert_eq!(finished("One [r].\n\nTwo\n\n[r]: x", 0), None);
        let settled = Settled::of(None, text).unwrap();
        assert_eq!(settled.rendered, markdown(&text[..text.len() - 5]));
        assert_eq!(Settled::of(Some(&settled), "Else"), None, "another text");
    }
}
