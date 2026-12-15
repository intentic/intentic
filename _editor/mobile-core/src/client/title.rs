//! The title a conversation this phone just started wears until the roster names it (redesign area 2): the web's
//! `deriveTitle` (sandbox-contract `text/title.ts`) in its main lines. The prompt is read as prose, fences and quotes
//! left out; its first line with letters, openers like "Hey, can you" stripped, cut at its first sentence and then on a
//! word boundary within the daemon's 80 characters, and capitalized when it starts as plain lowercase prose. The
//! web's other turns (a narrated opening skipped for the ask after it, paths and links shortened) are not ported: the
//! roster's own title replaces this one within a frame or two.

/// The daemon's cap on a title (`MAX_TITLE_LENGTH`).
const MAX_LENGTH: usize = 80;
/// Below this, a sentence-shaped cut is more likely an abbreviation than a sentence.
const MIN_SENTENCE: usize = 12;
/// A word-boundary cut before this point strands a fragment; cutting mid-word beats a near-empty title.
const MIN_WORD_CUT: usize = MAX_LENGTH * 3 / 5;

/// Ways an ask opens without starting, matched case-insensitively and stripped one layer at a time.
const OPENERS: &[&str] = &[
    "hey",
    "hi",
    "hello",
    "yo",
    "ok",
    "okay",
    "so",
    "well",
    "also",
    "btw",
    "now",
    "next",
    "then",
    "please",
    "pls",
    "can you",
    "could you",
    "would you",
    "will you",
    "can we",
    "could we",
    "i want you to",
    "i need you to",
    "i'd like you to",
    "i would like you to",
    "i want to",
    "i need to",
    "let's",
    "lets",
];

/// The title for a conversation whose first message is `prompt`.
pub(super) fn derive(prompt: &str) -> String {
    let prose = prose_lines(prompt);
    let line = prose
        .iter()
        .map(|line| without_opener(line))
        .find(|line| line.chars().any(char::is_alphabetic))
        .or_else(|| prose.first().cloned())
        .unwrap_or_else(|| one_line(prompt));
    capitalized(&clamped(&first_sentence(&line)))
}

/// Its lines outside fenced code and quotes, each on one line of single spaces, empty ones left out.
fn prose_lines(prompt: &str) -> Vec<String> {
    let mut fenced = false;
    let mut lines = Vec::new();
    for line in prompt.lines() {
        let trimmed = line.trim_start();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            fenced = !fenced;
            continue;
        }
        if fenced || trimmed.starts_with('>') {
            continue;
        }
        let line = one_line(line);
        if !line.is_empty() {
            lines.push(line);
        }
    }
    lines
}

fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// `line` without the openers it starts with, unless that leaves one word or none: then it was a greeting.
fn without_opener(line: &str) -> String {
    let mut text = line;
    while let Some(rest) = OPENERS.iter().find_map(|opener| {
        let head = text.get(..opener.len())?;
        let rest = &text[opener.len()..];
        (head.eq_ignore_ascii_case(opener)
            && rest
                .chars()
                .next()
                .is_none_or(|next| !next.is_alphanumeric()))
        .then_some(rest)
    }) {
        text = rest.trim_start_matches(|c: char| c.is_whitespace() || ",.:;!—–-".contains(c));
    }
    if text.len() == line.len() || !text.trim().contains(' ') {
        line.to_owned()
    } else {
        text.to_owned()
    }
}

/// Up to its first sentence's end, when that end is far enough in; a `.` left off, `?` and `!` kept.
fn first_sentence(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let end = (0..chars.len()).find(|&at| {
        matches!(chars[at], '.' | '!' | '?')
            && chars.get(at + 1).is_none_or(|next| next.is_whitespace())
    });
    match end {
        Some(end) if end >= MIN_SENTENCE => {
            let kept = if chars[end] == '.' { end } else { end + 1 };
            chars[..kept].iter().collect()
        }
        _ => text.to_owned(),
    }
}

/// At most [`MAX_LENGTH`] characters with its ellipsis, cut on a word boundary where one is near enough the end.
fn clamped(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= MAX_LENGTH {
        return text.to_owned();
    }
    let cut = &chars[..MAX_LENGTH - 1];
    let kept = match cut.iter().rposition(|c| *c == ' ') {
        Some(boundary) if boundary >= MIN_WORD_CUT => &cut[..boundary],
        _ => cut,
    };
    let kept: String = kept.iter().collect();
    format!(
        "{}…",
        kept.trim_end_matches(|c: char| c.is_whitespace() || ",;:—–-".contains(c))
    )
}

/// Capitalized only when its first word is plain lowercase prose; an identifier, path or abbreviation keeps its case.
fn capitalized(text: &str) -> String {
    let first = text.split(' ').next().unwrap_or_default();
    let plain = first.chars().next().is_some_and(|c| c.is_ascii_lowercase())
        && !first
            .chars()
            .any(|c| c.is_ascii_uppercase() || "/.\\".contains(c));
    if !plain {
        return text.to_owned();
    }
    let mut chars = text.chars();
    chars
        .next()
        .map(|head| head.to_uppercase().chain(chars).collect())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::derive;

    #[test]
    fn titles_a_prompt_by_its_first_ask() {
        assert_eq!(
            derive(
                "Hey, can you add Stripe checkout to the pricing page? Annual plans get 20% off."
            ),
            "Add Stripe checkout to the pricing page?"
        );
        assert_eq!(
            derive("```\nerror: boom\n```\nfix the flaky upload test. It fails on CI."),
            "Fix the flaky upload test"
        );
        assert_eq!(derive("src/app.ts is broken"), "src/app.ts is broken");
        let long = "make the board's cards answer a waiting question in place without opening the conversation at all, ever";
        let title = derive(long);
        assert!(
            title.chars().count() <= 80 && title.ends_with('…'),
            "{title}"
        );
        assert!(title.starts_with("Make the board's cards"));
        assert_eq!(derive("Hi there"), "Hi there");
    }
}
